import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JOB_KINDS, JOB_KIND_LABELS, jobKind, workshopCar, workshopHistory, workshopJob } from '../../src/lib/workshopHistory.ts';

/*
 * The workshop history is counted from free text, so what matters is that a
 * line is read the way the workshop meant it and that nothing is guessed.
 * Phone numbers and plates in here are made up.
 */

test('the kind of job comes from the words of the line', () => {
  const cases = {
    'sleutel met ab bijmaken': 'sleutel_ab',
    'klapsleutel 3 knoppen': 'sleutel_ab',
    'sleutel zonder afstandsbediening': 'sleutel_zonder_ab',
    'keyless sleutel bijmaken': 'keyless',
    'smart key': 'keyless',
    'reservesleutel': 'sleutel',
    'nieuwe behuizing': 'behuizing',
    'contactslot vervangen': 'contactslot',
    'cilinder': 'slot',
  };
  for (const [work, kind] of Object.entries(cases)) assert.equal(jobKind(work), kind, work);
});

test('a fault is a repair, unless the line asks for a new key', () => {
  assert.equal(jobKind('sleutel werkt niet'), 'reparatie');
  assert.equal(jobKind('deurslot defect'), 'reparatie');
  assert.equal(jobKind('alle sleutels kwijt nieuwe sleutel'), 'sleutel');
});

test('a line that names no work stays "overig", it is not guessed', () => {
  assert.equal(jobKind(''), 'overig');
  assert.equal(jobKind('apk'), 'overig');
  for (const kind of JOB_KINDS) assert.equal(JOB_KIND_LABELS[kind].length, 2);
});

test('makes are read with their short names, markers and typing mistakes', () => {
  assert.deepEqual(workshopCar('VW Golf 7'), { make: 'Volkswagen', model: 'Golf' });
  assert.deepEqual(workshopCar('R Volkswagen Polo'), { make: 'Volkswagen', model: 'Polo' });
  assert.deepEqual(workshopCar('R/B bmw 320d'), { make: 'BMW', model: '3 Serie' });
  assert.deepEqual(workshopCar('Mercedes C180'), { make: 'Mercedes-Benz', model: 'C-Klasse' });
  assert.deepEqual(workshopCar('citroen berlingo'), { make: 'Citroën', model: 'Berlingo' });
  assert.deepEqual(workshopCar('Peugot 208'), { make: 'Peugeot', model: '208' });
  assert.deepEqual(workshopCar('Ford Tranist'), { make: 'Ford', model: 'Transit' });
  assert.deepEqual(workshopCar('Renault Megan'), { make: 'Renault', model: 'Megane' });
});

test('a make without a known model keeps the model open; an unknown word is no car', () => {
  assert.deepEqual(workshopCar('Tesla'), { make: 'Tesla', model: null });
  assert.deepEqual(workshopCar('Maxus'), { make: 'Maxus', model: null });
  assert.equal(workshopCar('fiets'), null);
  assert.equal(workshopCar(null), null);
});

test('a calendar line becomes a job; a note or a day off does not', () => {
  assert.deepEqual(workshopJob('VW Golf 2015 sleutel met ab 0612345678 €150'), { make: 'Volkswagen', model: 'Golf', kind: 'sleutel_ab', year: 2015 });
  assert.deepEqual(workshopJob('Opel Corsa 12-AB-34 contactslot'), { make: 'Opel', model: 'Corsa', kind: 'contactslot', year: null });
  assert.deepEqual(workshopJob('0612345678 sleutel bijmaken'), { make: null, model: null, kind: 'sleutel', year: null });
  assert.equal(workshopJob('Vrij'), null);
  assert.equal(workshopJob('Bestelling ophalen'), null);
});

test('the history counts per make, model, kind and year, and keeps planned work apart', () => {
  const history = workshopHistory([
    { starts_at: '2024-03-05T09:00:00Z', title: 'VW Golf 2015 sleutel met ab 0612345678' },
    { starts_at: '2026-06-01T09:00:00Z', title: 'VW Golf sleutel zonder ab 0612345678' },
    { starts_at: '2026-12-22T23:30:00Z', title: 'VW Polo behuizing 0612345678' }, // 00:30 on the 23rd in Amsterdam: today
    { starts_at: '2027-01-05T09:00:00Z', title: 'Opel Corsa 12-AB-34 contactslot' },
    { starts_at: '2026-06-01T09:00:00Z', title: 'Vrij' },
    { starts_at: 'not a date', title: 'VW Golf sleutel' },
  ], '2026-12-23');

  assert.equal(history.jobs, 3);
  assert.equal(history.planned, 1);
  assert.equal(history.other, 1);
  assert.equal(history.unknownCar, 0);
  assert.equal(history.from, '2024-03-05');
  assert.equal(history.to, '2026-12-23');
  assert.deepEqual(history.years, [2024, 2026]);
  assert.deepEqual(history.kinds.map((row) => [row.kind, row.total, row.recent]), [['sleutel_ab', 1, 0], ['sleutel_zonder_ab', 1, 1], ['behuizing', 1, 1]]);

  const [vw, opel] = history.makes;
  assert.equal(vw.make, 'Volkswagen');
  assert.deepEqual([vw.total, vw.recent, vw.planned], [3, 2, 0]);
  assert.deepEqual(vw.perYear, { 2024: 1, 2026: 2 });
  assert.deepEqual(vw.models.map((model) => [model.model, model.total, model.recent]), [['Golf', 2, 1], ['Polo', 1, 1]]);
  assert.deepEqual(vw.models[0].recentKinds, { sleutel_zonder_ab: 1 });
  // Planned work is shown, but is no history yet: it adds to no total and no kind.
  assert.deepEqual([opel.make, opel.total, opel.planned], ['Opel', 0, 1]);
  assert.deepEqual(opel.kinds, {});
});

test('lines without a make are counted last and say so', () => {
  const history = workshopHistory([
    { starts_at: '2026-05-01T09:00:00Z', title: '0612345678 sleutel bijmaken' },
    { starts_at: '2026-05-02T09:00:00Z', title: '0612345678 sleutel bijmaken' },
    { starts_at: '2026-05-03T09:00:00Z', title: 'Toyota Yaris 0612345678 sleutel' },
  ], '2026-12-23');
  assert.equal(history.unknownCar, 2);
  assert.deepEqual(history.makes.map((make) => make.make), ['Toyota', null]);
});

test('an empty calendar gives an empty history', () => {
  const history = workshopHistory([], '2026-12-23');
  assert.deepEqual([history.jobs, history.planned, history.from, history.makes.length], [0, 0, null, 0]);
});
