// A free-text calendar line -> its parts (src/lib/agendaEntryParse.ts). Pure. Phone numbers here are made up.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agendaEntryKind, agendaEntryLabel, parseAgendaEntry } from '../../src/lib/agendaEntryParse.ts';

test('the newer way of writing: marker, car, plate, job, phone and a starred note', () => {
  assert.deepEqual(parseAgendaEntry('(R) Ford Transit Custom (VHD-65-G) - remote kijken waarom niet werkt. Geen diagnose/uitleeskosten betaald de vorige keer / 0612345678 *laat auto dag staan*'), {
    code: 'R', car: 'Ford Transit Custom', year: null, plates: ['VHD-65-G'], phones: ['0612345678'], price: null, time: null,
    notes: ['laat auto dag staan'], work: 'remote kijken waarom niet werkt. Geen diagnose/uitleeskosten betaald de vorige keer',
  });
});

test('the older way of writing: time, car, year, plate, price and phone in one line', () => {
  assert.deepEqual(parseAgendaEntry('15 uur seat alhambra 2009 95-kjk-5 135,- 0612345678'), {
    code: null, car: 'Seat Alhambra', year: 2009, plates: ['95-KJK-5'], phones: ['0612345678'], price: '€ 135', time: '15:00', notes: [], work: null,
  });
});

test('a time between stars is the time, not a note; a two-letter marker with a slash is kept', () => {
  const p = parseAgendaEntry('(R/R) VW Golf (J-431-NK) - deurmechaniek linksachter vervangen / 0612345678 *10:00*');
  assert.equal(p.code, 'R/R');
  assert.equal(p.time, '10:00');
  assert.deepEqual(p.notes, []);
  assert.equal(p.car, 'VW Golf');
  assert.equal(p.work, 'deurmechaniek linksachter vervangen');
});

test('the words after a make are the model only when they are not the job', () => {
  assert.equal(parseAgendaEntry('renault trafic met ab ? 14 uur 0612345678 135,- jan').car, 'Renault Trafic');
  assert.equal(parseAgendaEntry('Peugeot sleutel bij 130,- 0612345678').car, 'Peugeot');
  assert.equal(parseAgendaEntry('12:00 Citroen C4 GrandTourer').car, 'Citroën C4 GrandTourer');
  assert.equal(parseAgendaEntry('13 uur BMW 3 2007 Sleutel bij / reparatie').car, 'BMW 3');
  assert.equal(parseAgendaEntry('15.30 uur vw polo 130').car, 'VW Polo', 'a bare number after the model is not part of it');
});

test('a number that is a model stays in the car; a year elsewhere is the build year', () => {
  const peugeot = parseAgendaEntry('Peugeot 2008 (KT-128-P) - sleutel ab');
  assert.equal(peugeot.car, 'Peugeot 2008');
  assert.equal(peugeot.year, null);
  const megane = parseAgendaEntry('renault megane 2022 €225,- 0612345678');
  assert.equal(megane.car, 'Renault Megane');
  assert.equal(megane.year, 2022);
  assert.equal(megane.price, '€ 225');
});

test('price: with euro sign or ",-", and ex btw when the line says so', () => {
  assert.equal(parseAgendaEntry('VW Passat 2012 stuurkolom emulator 250,- ex jan').price, '€ 250 ex btw');
  assert.equal(parseAgendaEntry('Kia Rio (9-KSR-71) - sleutel 135,-').price, '€ 135');
  assert.equal(parseAgendaEntry('fiat 500 2017 zonder ab').price, null);
});

test('plates: every Dutch layout with dashes; other dashed words are left alone', () => {
  for (const plate of ['P-992-FT', '78-SK-DL', 'KF-626-P', 'V-32-NND', '55-VFP-8', 'S-939-VZ', '09-BT-DG', 'GT-176-J']) {
    assert.deepEqual(parseAgendaEntry(`opel corsa ${plate.toLowerCase()} sleutel`).plates, [plate], plate);
  }
  assert.deepEqual(parseAgendaEntry('afspraak 19-03-26 saab 9-3 sleutel').plates, [], 'a date and a model are no plate');
  assert.equal(parseAgendaEntry('Kadjar sleutel kaart kenteken S-939-VZ').work, 'Kadjar sleutel kaart');
});

test('phones: mobile, landline and +31, each once; none found in a masked title', () => {
  assert.deepEqual(parseAgendaEntry('kia 06 12 34 56 78 / 020-4412345 / +31612345678').phones, ['0612345678', '0204412345']);
  assert.deepEqual(parseAgendaEntry('kia sleutel ••• bellen').phones, []);
});

test('a line without anything recognisable comes back whole', () => {
  assert.deepEqual(parseAgendaEntry('bak buiten zetten'), { code: null, car: null, year: null, plates: [], phones: [], price: null, time: null, notes: [], work: 'bak buiten zetten' });
  assert.equal(parseAgendaEntry('Rene vrij').work, 'Rene vrij');
  assert.equal(parseAgendaEntry('').work, null);
});

test('the kind of a line: work on a car, time off, or another note', () => {
  assert.equal(agendaEntryKind('(M) VW Tiguan (P-992-FT) - sleutel ab / 0612345678'), 'job');
  assert.equal(agendaEntryKind('sleutel ophalen 0612345678'), 'job', 'a phone number means a customer');
  assert.equal(agendaEntryKind('Rene vrij'), 'off');
  assert.equal(agendaEntryKind('Kerstvakantie'), 'off');
  assert.equal(agendaEntryKind('meivakantie'), 'off');
  assert.equal(agendaEntryKind('Gesloten'), 'off');
  assert.equal(agendaEntryKind('Kantoor'), 'note');
  assert.equal(agendaEntryKind('bak buiten zetten'), 'note');
  assert.equal(agendaEntryKind('vrijdag bellen'), 'note', '"vrij" inside another word is not time off');
});

test('the tile label shows the car and the job, never the phone or the plate', () => {
  assert.equal(agendaEntryLabel('(M) VW Tiguan (P-992-FT) - sleutel ab / 0612345678'), '(M) VW Tiguan · sleutel ab');
  assert.equal(agendaEntryLabel('15 uur seat alhambra 2009 95-kjk-5 135,- 0612345678', true), '15:00 Seat Alhambra');
  assert.equal(agendaEntryLabel('15 uur seat alhambra 2009', false), 'Seat Alhambra');
  assert.equal(agendaEntryLabel('Kantoor'), 'Kantoor');
});
