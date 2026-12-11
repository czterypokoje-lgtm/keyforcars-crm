// What the team assistant knows and learns (migration 0163): the columns it writes, the Dutch
// full-text search, and that a proposal stays out of the answers until the office confirms it.
// Facts here are made up. Runs on the PGlite harness (migrations through 0135 + 0163).
//   node --test tests/pglite/assistant-knowledge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';

const setup = () => freshDb({ plus: ['0163_kfc_assistant_knowledge.sql'] });

/** One row the way the tool `remember` writes it (status 'proposed', key under kfc.assistant.). */
const propose = (db, key, answer, extra = {}) => db.sql(
  `insert into public.agent_knowledge (key, topic, question, answer, status, source, evidence, proposed_at)
   values ($1, 'other', $2, $3, 'proposed', 'assistent 2026-12-11', $4, now()) returning key`,
  [`kfc.assistant.${key}`, answer.slice(0, 60), answer, extra.evidence ?? null],
);

/** How tools.knowledge.ts searches: KeyForCars keys, the given statuses, Dutch websearch. */
const search = (db, query, statuses = ['confirmed']) => db.sql(
  `select key, status from public.agent_knowledge
    where key like 'kfc.%' and status = any ($2) and search @@ websearch_to_tsquery('dutch', $1)
    order by key`,
  [query, statuses],
);

test('0163 adds where a proposal came from, and a search column on both tables', async () => {
  const db = await setup();
  try {
    const [row] = await db.sql(
      `select column_name, data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'agent_knowledge' and column_name = 'search'`);
    assert.equal(row?.data_type, 'tsvector');
    const columns = (await db.sql(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'agent_knowledge'
          and column_name in ('evidence', 'proposed_by', 'proposed_at') order by column_name`)).map((c) => c.column_name);
    assert.deepEqual(columns, ['evidence', 'proposed_at', 'proposed_by']);

    const docs = (await db.sql(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'kfc_assistant_docs' order by column_name`)).map((c) => c.column_name);
    assert.deepEqual(docs, ['body', 'search', 'slug', 'source', 'title', 'updated_at']);
    // Same as the price list (0148): nothing but the service-role key gets in.
    assert.equal(await db.sql(`select has_table_privilege('anon', 'public.kfc_assistant_docs', 'select') as ok`).then((r) => r[0].ok), false);
    assert.equal(await db.sql(`select has_table_privilege('authenticated', 'public.kfc_assistant_docs', 'select') as ok`).then((r) => r[0].ok), false);
  } finally { await db.close(); }
});

test('the Dutch search finds a fact on another form of the same word', async () => {
  const db = await setup();
  try {
    await db.sql(
      `insert into public.agent_knowledge (key, topic, question, answer, status, approved_at)
       values ('kfc.duration.sleutel', 'duration', 'Hoe lang duurt een sleutel?',
               'Een extra sleutel programmeren duurt bij ons ongeveer een uur.', 'confirmed', now())`);
    assert.deepEqual((await search(db, 'sleutels programmeren')).map((r) => r.key), ['kfc.duration.sleutel'],
      'the plural finds the singular');
    assert.deepEqual(await search(db, 'kentekenplaat maken'), [], 'a question it knows nothing about finds nothing');
  } finally { await db.close(); }
});

test('what the assistant learned stays out of the answers until the office confirms it', async () => {
  const db = await setup();
  try {
    await propose(db, 'geen_motorsleutels', 'Wij maken geen motorsleutels; verwijs naar de werkplaats in Haarlem.',
      { evidence: 'monteur: doen wij motorsleutels?' });
    assert.deepEqual(await search(db, 'motorsleutels'), [], 'a proposal is not a fact');
    assert.deepEqual((await search(db, 'motorsleutels', ['confirmed', 'proposed'])).map((r) => r.status), ['proposed'],
      'only when the assistant explicitly asks for proposals');

    // The office confirms it on /admin/agenda/antwoorden (the existing POST /api/admin/workshop/knowledge).
    await db.sql(`update public.agent_knowledge set status = 'confirmed', approved_at = now() where key = 'kfc.assistant.geen_motorsleutels'`);
    assert.deepEqual((await search(db, 'motorsleutels')).map((r) => r.status), ['confirmed']);

    const [row] = await db.sql(`select evidence, proposed_at, source from public.agent_knowledge where key = 'kfc.assistant.geen_motorsleutels'`);
    assert.match(row.evidence, /doen wij motorsleutels/, 'the snippet the office judged it on is kept');
    assert.ok(row.proposed_at, 'and when it was proposed');
    assert.match(row.source, /^assistent /);
  } finally { await db.close(); }
});

test('the manuals are searchable in Dutch too', async () => {
  const db = await setup();
  try {
    await db.sql(
      `insert into public.kfc_assistant_docs (slug, title, body, source)
       values ('inkoopfacturen-1', 'Inkoopfacturen',
               'Een inkoopfactuur boeken begint bij het scannen van de bon in de werkplaats.', 'docs/inkoopfacturen.md')`);
    const hits = await db.sql(
      `select slug from public.kfc_assistant_docs where search @@ websearch_to_tsquery('dutch', $1)`, ['inkoopfacturen scannen']);
    assert.deepEqual(hits.map((h) => h.slug), ['inkoopfacturen-1'], 'the plural finds the singular in the text');
    // The body is a generated column's input: changing it changes what is found.
    await db.sql(`update public.kfc_assistant_docs set body = 'Niets over bonnen.' where slug = 'inkoopfacturen-1'`);
    assert.deepEqual(await db.sql(`select slug from public.kfc_assistant_docs where search @@ websearch_to_tsquery('dutch', 'scannen')`), []);
  } finally { await db.close(); }
});
