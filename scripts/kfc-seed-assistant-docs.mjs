#!/usr/bin/env node
/*
 * De handleidingen uit docs/ als zoekbare stukken voor de teamassistent
 * (public.kfc_assistant_docs, migratie 0163).
 *
 *   node scripts/kfc-seed-assistant-docs.mjs > /tmp/assistant-docs.sql
 *
 * Dit script PRINT alleen SQL. Het maakt geen verbinding met een database en
 * leest geen .env: de live-klantendatabase kan er dus niet door geraakt
 * worden. Het resultaat ga je zelf na en voer je zelf uit (Supabase SQL editor
 * of psql).
 *
 * Per bestand eerst een delete op `source`, dan de stukken: twee keer draaien
 * geeft hetzelfde resultaat en oude stukken blijven niet achter.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chunkDoc, docSlug, docTitle } from '../src/lib/staffAssistant/knowledge.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/* Wat een monteur of het kantoor echt nodig heeft. Geen plannen, geen analyses. */
const ALLOWLIST = [
  'docs/keyforcars-installatie.md',
  'docs/keyforcars-development.md',
  'docs/inkoopfacturen.md',
  'docs/voorraad-rapporten.md',
  'docs/kfc-go-live.md',
];

const quote = (text) => `'${String(text).replaceAll("'", "''")}'`;

let files = 0;
let chunks = 0;
const out = ['-- gegenereerd door scripts/kfc-seed-assistant-docs.mjs; nalopen voordat je dit uitvoert', 'begin;'];

for (const file of ALLOWLIST) {
  let body;
  try {
    body = readFileSync(join(REPO, file), 'utf8');
  } catch {
    process.stderr.write(`overgeslagen (bestaat niet): ${file}\n`);
    continue;
  }
  files += 1;
  out.push('', `-- ${file}`, `delete from public.kfc_assistant_docs where source = ${quote(file)};`);
  chunkDoc(body).forEach((chunk, index) => {
    chunks += 1;
    out.push(
      'insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('
      + `${quote(docSlug(file, index))}, ${quote(docTitle(file, chunk))}, ${quote(chunk)}, ${quote(file)}, now());`,
    );
  });
}

out.push('', 'commit;');
process.stdout.write(`${out.join('\n')}\n`);
process.stderr.write(`${files} bestanden, ${chunks} stukken. Niets uitgevoerd: dit is alleen SQL op stdout.\n`);
