// What the team assistant may remember and how its search orders the hits
// (src/lib/staffAssistant/knowledge.ts). Pure, no database.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANT_KEY_PREFIX, DOC_CHUNK, assistantKey, checkFact, chunkDoc, docSlug, docTitle, rankHits,
} from '../../src/lib/staffAssistant/knowledge.ts';

const refused = (fact) => {
  const result = checkFact(fact);
  assert.equal(result.ok, false, `should have been refused: ${fact}`);
  return result.reason;
};

test('a fact the assistant may remember is cleaned up', () => {
  assert.deepEqual(checkFact('  Wij   doen geen\nmotorsleutels. '), { ok: true, fact: 'Wij doen geen motorsleutels.' });
});

test('too short or too long is not a fact', () => {
  assert.match(refused('te kort'), /te kort/);
  assert.match(refused(`${'a'.repeat(401)}`), /te lang/);
  assert.match(refused(42), /tekst/);
  assert.equal(checkFact('a'.repeat(400)).ok, true);
});

test('contact details, bank details, prices and secrets are refused', () => {
  assert.match(refused('Mail de inkoop naar inkoop@example.test voor een nabestelling.'), /e-mailadres/);
  assert.match(refused('De werkplaats is te bereiken op 06 12 34 56 78 bij spoed.'), /telefoonnummer/);
  assert.match(refused('Betalen aan leverancier op +31 20 123 4567 bij spoed.'), /telefoonnummer/);
  assert.match(refused('Rekening van de leverancier is NL91ABNA0417164300 voor inkoop.'), /rekeningnummer/);
  assert.match(refused('Rekening van de leverancier is NL91 ABNA 0417 1643 00 bij inkoop.'), /rekeningnummer/);
  assert.match(refused('Een sleutel bijmaken kost € 135 inclusief btw.'), /[Pp]rijzen staan in de prijslijst/);
  assert.match(refused('Een sleutel bijmaken is 135 euro inclusief btw.'), /prijslijst/);
  assert.match(refused('Het tarief voor een nieuwe behuizing is 45 bij ons.'), /prijslijst/);
  assert.match(refused('Het wachtwoord van de sleutelmachine staat op de sticker.'), /wachtwoord of een sleutel/);
  assert.match(refused('Gebruik api_key uit de la van het kantoor voor de machine.'), /wachtwoord of een sleutel/);
  assert.match(refused('De code is sk-live-abc123def456ghi789jkl012mno345pqr voor de machine.'), /wachtwoord of een sleutel/);
});

test('ordinary Dutch with long words and dates is not mistaken for a secret or an IBAN', () => {
  for (const fact of [
    'Sleutel-bijmaken-met-afstandsbediening duurt bij ons ongeveer een uur.',
    'Een Golf van bj 2018 tot 2021 heeft dezelfde sleutel als een Polo.',
    'De werkplaats is op zaterdag dicht; afspraken lopen tot 17:00 door.',
  ]) assert.equal(checkFact(fact).ok, true, fact);
});

test('a remembered fact gets its own key under kfc.assistant.', () => {
  assert.equal(assistantKey('Wij doen geen motorsleutels.'), `${ASSISTANT_KEY_PREFIX}wij_doen_geen_motorsleutels`);
  assert.ok(assistantKey('€€€ ???').startsWith(ASSISTANT_KEY_PREFIX), 'a fact without letters still gets a key');
  assert.equal(assistantKey('€€€ ???'), `${ASSISTANT_KEY_PREFIX}item`);
});

test('the best hits first; a tie goes to the confirmed row and then to the key', () => {
  const rows = [
    { key: 'kfc.b', text: 'Een sleutel aanleren duurt een uur', confirmed: false },
    { key: 'kfc.a', text: 'Een sleutel aanleren duurt een uur', confirmed: false },
    { key: 'kfc.c', text: 'Een sleutel aanleren duurt een uur', confirmed: true },
    { key: 'kfc.d', text: 'De werkplaats is zaterdag dicht', confirmed: true },
  ];
  assert.deepEqual(rankHits(rows, 'sleutel aanleren').map((r) => r.key), ['kfc.c', 'kfc.a', 'kfc.b', 'kfc.d']);
  assert.equal(rankHits(rows, 'zaterdag')[0].key, 'kfc.d');
  // A whole word counts double, so the row that really says it wins.
  assert.equal(rankHits([
    { key: 'kfc.deel', text: 'sleutelbehuizing vervangen' },
    { key: 'kfc.heel', text: 'sleutel vervangen' },
  ], 'sleutel')[0].key, 'kfc.heel');
  assert.equal(rankHits(rows, 'sleutel', 2).length, 2, 'at most the limit');
  assert.deepEqual(rankHits([], 'sleutel'), []);
});

test('a manual is cut on a blank line, and a chunk knows where it came from', () => {
  const doc = `# Inkoopfacturen\n\n${'a'.repeat(900)}\n\n${'b'.repeat(900)}\n\n${'c'.repeat(DOC_CHUNK + 200)}`;
  const chunks = chunkDoc(doc);
  assert.ok(chunks.length >= 3, `got ${chunks.length}`);
  assert.ok(chunks.every((c) => c.length <= DOC_CHUNK), 'no chunk is bigger than asked');
  assert.ok(chunks[0].startsWith('# Inkoopfacturen'), 'the first chunk keeps the heading');
  assert.ok(chunks.join('').includes('c'.repeat(DOC_CHUNK)), 'a paragraph that is too long on its own is cut, not dropped');
  assert.equal(docSlug('docs/inkoopfacturen.md', 2), 'inkoopfacturen-3');
  assert.equal(docTitle('docs/inkoopfacturen.md', chunks[0]), 'Inkoopfacturen');
  assert.equal(docTitle('docs/inkoopfacturen.md', 'zonder kop'), 'inkoopfacturen');
});
