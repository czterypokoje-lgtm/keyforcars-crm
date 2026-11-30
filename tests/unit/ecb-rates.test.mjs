// ECB csvdata parsing and picking the rate for a date (src/lib/ecbRates.ts). Pure: no network.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEcbCsv, pickRate } from '../../src/lib/ecbRates.ts';

// Shape of https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?...&format=csvdata (shortened).
const SAMPLE = `KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE
EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-18,1.0975,A,"US dollar/Euro, ECB reference"
EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-17,1.0962,A,"US dollar/Euro, ECB reference"
EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-19,,M,"US dollar/Euro, ECB reference"
EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-20,1.099,A,"US dollar/Euro, ECB reference"
`;

test('reads TIME_PERIOD and OBS_VALUE, oldest first, skipping empty values', () => {
  assert.deepEqual(parseEcbCsv(SAMPLE), [
    { date: '2026-11-17', rate: 1.0962 }, { date: '2026-11-18', rate: 1.0975 }, { date: '2026-11-20', rate: 1.099 },
  ]);
});

test('an empty answer (weekend, holiday) or another format gives no rows', () => {
  assert.deepEqual(parseEcbCsv(''), []);
  assert.deepEqual(parseEcbCsv('KEY,FREQ,TIME_PERIOD\n'), []);
  assert.deepEqual(parseEcbCsv('<html>error</html>'), []);
  assert.deepEqual(parseEcbCsv('\r\nTIME_PERIOD,OBS_VALUE\r\n2026-11-20,abc\r\n2026-11-21,-1\r\n'), []);
});

test('the rate for a date is the last one on or before it', () => {
  const rows = parseEcbCsv(SAMPLE);
  assert.deepEqual(pickRate(rows, '2026-11-20'), { date: '2026-11-20', rate: 1.099 });
  assert.deepEqual(pickRate(rows, '2026-11-22'), { date: '2026-11-20', rate: 1.099 }, 'Sunday: Friday\'s rate');
  assert.deepEqual(pickRate(rows, '2026-11-19'), { date: '2026-11-18', rate: 1.0975 }, 'no value that day');
  assert.equal(pickRate(rows, '2026-11-16'), null);
  assert.equal(pickRate([], '2026-11-20'), null);
});
