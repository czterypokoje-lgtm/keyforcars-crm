// Stepper state on a booked purchase invoice (src/lib/purchaseInvoiceStepper.ts).
//   node --test tests/unit/purchase-invoice-stepper.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { purchaseInvoiceSteps } from '../../src/lib/purchaseInvoiceStepper.ts';

const hrefs = { receiving: '/admin/inkoop#purchase-1', deviations: '/admin/inkoop#afwijkingen', counts: '/admin/voorraad#te-tellen-na-ontvangst' };

test('everything settled: every step done, nothing to click', () => {
  const steps = purchaseInvoiceSteps({ linesTotal: 3, linesReceived: 3, deviationsOpen: 0, drawersOpen: 0 }, hrefs);
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, true]);
  assert.deepEqual(steps.map((s) => s.href), [null, null, null, null]);
  assert.equal(steps[1].label, 'Ontvangen (3/3)');
});

test('not fully received yet: the receiving step links to the order', () => {
  const steps = purchaseInvoiceSteps({ linesTotal: 3, linesReceived: 1, deviationsOpen: 0, drawersOpen: 0 }, hrefs);
  assert.equal(steps[1].done, false);
  assert.equal(steps[1].href, hrefs.receiving);
  assert.equal(steps[1].label, 'Ontvangen (1/3)');
});

test('an invoice with no goods lines (charges only) counts received as done', () => {
  const steps = purchaseInvoiceSteps({ linesTotal: 0, linesReceived: 0, deviationsOpen: 0, drawersOpen: 0 }, hrefs);
  assert.equal(steps[1].done, true);
  assert.equal(steps[1].label, 'Ontvangen (0/0)');
});

test('open deviations and open counts link to where they are handled', () => {
  const steps = purchaseInvoiceSteps({ linesTotal: 2, linesReceived: 2, deviationsOpen: 2, drawersOpen: 1 }, hrefs);
  assert.equal(steps[2].href, hrefs.deviations);
  assert.equal(steps[2].label, 'Afwijkingen (2 open)');
  assert.equal(steps[3].href, hrefs.counts);
  assert.equal(steps[3].label, 'Na-telling (1 open)');
});

test('settled deviations and counts show no link', () => {
  const steps = purchaseInvoiceSteps({ linesTotal: 2, linesReceived: 2, deviationsOpen: 0, drawersOpen: 0 }, hrefs);
  assert.equal(steps[2].href, null);
  assert.equal(steps[2].label, 'Geen afwijkingen');
  assert.equal(steps[3].href, null);
  assert.equal(steps[3].label, 'Na-telling klaar');
});
