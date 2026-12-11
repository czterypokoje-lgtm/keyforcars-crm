/*
 * validateSalesInvoice (src/lib/salesInvoiceCreate.ts): the pure half of
 * creating a sales invoice — no database, no Next, so this proves the money
 * without Supabase.
 *   node --test tests/unit/sales-invoice-create.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSalesInvoice } from '../../src/lib/salesInvoiceCreate.ts';

const invoice = (over = {}) => ({
  client_name: 'Garage Jansen',
  lines: [{ description: 'Sleutel bijmaken', quantity: 1, unitPrice: 50, discount: 0, vatRate: 21 }],
  ...over,
});

test('happy path: totals computed once, rounded, nothing refused', () => {
  const result = validateSalesInvoice(invoice());
  assert.ok(!('error' in result), result.error);
  assert.equal(result.clientName, 'Garage Jansen');
  assert.equal(result.lines.length, 1);
  assert.equal(result.subtotal, 50);
  assert.equal(result.vatTotal, 10.5);
});

test('a negative unit price (Korting / Afronding line) is allowed', () => {
  const result = validateSalesInvoice(invoice({
    lines: [
      { description: 'Sleutel bijmaken', quantity: 1, unitPrice: 50, discount: 0, vatRate: 21 },
      { description: 'Korting', quantity: 1, unitPrice: -10, discount: 0, vatRate: 21 },
    ],
  }));
  assert.ok(!('error' in result), result.error);
  assert.equal(result.subtotal, 40);
});

test('a discount above its own (positive) line is refused', () => {
  const result = validateSalesInvoice(invoice({
    lines: [{ description: 'Sleutel bijmaken', quantity: 1, unitPrice: 50, discount: 60, vatRate: 21 }],
  }));
  assert.equal(result.error, 'Een korting is hoger dan de regel zelf');
  assert.equal(result.status, 400);
});

test('a new invoice that would total negative is refused, pointing at the creditfactuur', () => {
  const result = validateSalesInvoice(invoice({
    lines: [
      { description: 'Sleutel bijmaken', quantity: 1, unitPrice: 10, discount: 0, vatRate: 21 },
      { description: 'Korting', quantity: 1, unitPrice: -50, discount: 0, vatRate: 21 },
    ],
  }));
  assert.match(result.error, /creditfactuur/);
  assert.equal(result.status, 400);
});

test('a bad vat rate on a line is refused as a missing line', () => {
  const result = validateSalesInvoice(invoice({
    lines: [{ description: 'Sleutel bijmaken', quantity: 1, unitPrice: 50, discount: 0, vatRate: 'twintig' }],
  }));
  assert.equal(result.error, 'Elke regel heeft een omschrijving, aantal, prijs en btw nodig');
  assert.equal(result.status, 400);
});

test('no client name is refused before the lines are even read', () => {
  const result = validateSalesInvoice(invoice({ client_name: '' }));
  assert.equal(result.error, 'Naam van de klant is verplicht');
});

test('no lines at all is refused the same as a bad line', () => {
  const result = validateSalesInvoice(invoice({ lines: [] }));
  assert.equal(result.error, 'Elke regel heeft een omschrijving, aantal, prijs en btw nodig');
});
