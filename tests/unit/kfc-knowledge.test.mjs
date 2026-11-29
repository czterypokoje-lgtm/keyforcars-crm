// KeyForCars answers the office keeps in the CRM (src/lib/agentKnowledge.ts: cleanEntry, kfcKey). Pure.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KFC_KEY_PREFIX, cleanEntry, forAgent, kfcKey } from '../../src/lib/agentKnowledge.ts';

test('a new row gets a key under the KeyForCars prefix', () => {
  assert.equal(kfcKey('payment', 'Kan ik pinnen?'), 'kfc.payment.kan_ik_pinnen');
  assert.ok(kfcKey('zomaar', 'Iets anders').startsWith(`${KFC_KEY_PREFIX}other.`), 'an unknown topic falls under other');
});

test('a row from the office form: cleaned, or the wrong fields named', () => {
  assert.deepEqual(cleanEntry({ topic: 'payment', question: '  Kan ik   pinnen? ', answer: ' U kunt bij ons pinnen. ', rule: '', status: 'confirmed' }), {
    ok: true, value: { topic: 'payment', question: 'Kan ik pinnen?', answer: 'U kunt bij ons pinnen.', rule: null, status: 'confirmed' },
  });
  const wrong = (body) => cleanEntry({ topic: 'payment', question: 'Kan ik pinnen?', ...body }).fields;
  assert.deepEqual(wrong({ topic: 'geld' }), ['topic']);
  assert.deepEqual(wrong({ question: 'x' }), ['question']);
  assert.deepEqual(wrong({ answer: 'a'.repeat(2001) }), ['answer']);
  assert.deepEqual(wrong({ rule: 42 }), ['rule']);
  assert.deepEqual(wrong({ status: 'confirmed' }), ['answer'], 'a confirmed row must say something');
  assert.equal(cleanEntry({ topic: 'payment', question: 'Kan ik pinnen?', rule: 'Noem geen bedrag.', status: 'confirmed' }).ok, true, 'a rule alone is enough');
  assert.equal(cleanEntry({ topic: 'payment', question: 'Kan ik contant betalen?' }).value.status, 'proposed', 'not confirmed unless the form says so');
  assert.equal(cleanEntry({ topic: 'payment', question: 'Kan ik contant betalen?', status: 'unknown' }).value.status, 'unknown');
});

test('an agent states confirmed rows only; a proposal is a question it must not improvise on', () => {
  const row = (key, status, answer) => ({ key, topic: 'payment', question: key, answer, rule: null, status, asked_count: 0, last_asked_at: null, example: null, source: null, approved_at: null });
  const view = forAgent([row('pinnen', 'confirmed', 'U kunt bij ons pinnen.'), row('contant', 'proposed', 'Contant kan.'), row('tikkie', 'unknown', null), row('oud', 'retired', 'x')]);
  assert.deepEqual(view.facts.map((f) => f.answer), ['U kunt bij ons pinnen.']);
  assert.deepEqual(view.unknown.map((u) => u.question), ['contant', 'tikkie']);
});
