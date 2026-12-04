/**
 * The pure half of received e-mail (src/lib/inbox/emailParse.ts, 0152): Resend's JSON into a mail we can
 * store, safe storage paths for attachments, and the subject and domain rules. No network, no database.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressedToUs,
  attachmentPath,
  cleanSubject,
  isResendId,
  normaliseMessageId,
  parseReceivedEmail,
  receiveDomains,
  rawPath,
  safeFileName,
  storageContentType,
} from '../../src/lib/inbox/emailParse.ts';

const sample = {
  object: 'email',
  id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c',
  to: ['info@example-shop.nl'],
  from: 'klant@example.com',
  created_at: '2026-11-28T10:15:00.000Z',
  subject: 'Re: Fwd: Sleutel bestellen',
  html: '<p>Hallo,</p><p>Ik wil een sleutel &amp; een batterij.</p>',
  text: null,
  headers: {
    from: 'Jan Klant <Klant@Example.com>',
    'message-id': '<abc@mail.example.com>',
    'in-reply-to': '<prev@keyforcars.example>',
    references: '<first@keyforcars.example> <prev@keyforcars.example>',
  },
  cc: ['Collega <collega@example.com>'],
  reply_to: null,
  received_for: ['crm@in.example-shop.nl'],
  authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  message_id: '<abc@mail.example.com>',
  raw: { download_url: 'https://inbound.example/raw/1', expires_at: '2026-11-28T11:15:00.000Z' },
  attachments: [{ id: 'att-1', filename: 'foto sleutel.JPG', content_type: 'image/jpeg', size: 12345 }],
};

test('Resend JSON becomes a complete mail: sender name, envelope, HTML-only body, threading ids', () => {
  const m = parseReceivedEmail(sample, 'fallback');
  assert.equal(m.id, sample.id);
  assert.equal(m.from, 'klant@example.com');
  assert.equal(m.fromName, 'Jan Klant');
  assert.deepEqual(m.to, ['info@example-shop.nl']);
  assert.deepEqual(m.cc, ['collega@example.com']);
  assert.deepEqual(m.receivedFor, ['crm@in.example-shop.nl']);
  assert.equal(m.text, 'Hallo,\nIk wil een sleutel & een batterij.');
  assert.equal(m.html, sample.html);
  assert.equal(m.messageId, '<abc@mail.example.com>');
  assert.deepEqual(m.references, ['<prev@keyforcars.example>', '<first@keyforcars.example>', '<prev@keyforcars.example>']);
  assert.equal(m.rawUrl, 'https://inbound.example/raw/1');
  assert.deepEqual(m.authentication, { spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  assert.equal(m.attachments.length, 1);
  assert.equal(m.attachments[0].size, 12345);
});

test('headers as a list of name/value pairs parse the same as an object', () => {
  const m = parseReceivedEmail({ ...sample, headers: [{ name: 'From', value: 'A <a@b.nl>' }, { name: 'Message-ID', value: '<x@y>' }], message_id: null }, 'f');
  assert.equal(m.from, 'a@b.nl');
  assert.equal(m.messageId, '<x@y>');
});

test('a sparse response never throws and falls back to the id we asked for', () => {
  const m = parseReceivedEmail({}, '11111111-2222-3333-4444-555555555555');
  assert.equal(m.id, '11111111-2222-3333-4444-555555555555');
  assert.equal(m.from, '');
  assert.equal(m.text, '');
  assert.equal(m.html, null);
  assert.equal(m.rawUrl, null);
  assert.deepEqual(m.attachments, []);
});

test('storage names are one safe segment, keep their extension, and live in a dated folder per mail', () => {
  assert.equal(safeFileName('foto sleutel.JPG'), 'foto_sleutel.JPG');
  assert.equal(safeFileName('../../etc/passwd'), 'etc_passwd');
  assert.equal(safeFileName('Façade één.pdf'), 'Facade_een.pdf');
  assert.equal(safeFileName(''), 'bijlage');
  const long = safeFileName(`${'x'.repeat(300)}.pdf`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.pdf'));
  assert.equal(
    attachmentPath(sample.id, sample.created_at, 'att-1', 'foto sleutel.JPG'),
    `email/2026/11/${sample.id}/att-1-foto_sleutel.JPG`
  );
  assert.equal(rawPath(sample.id, sample.created_at), `email/2026/11/${sample.id}/original.eml`);
  assert.ok(!attachmentPath('a/../b', null, '../x', '/etc/passwd').includes('..'));
});

test('anything a browser would render is stored as a download', () => {
  assert.equal(storageContentType('text/html; charset=utf-8'), 'application/octet-stream');
  assert.equal(storageContentType('image/svg+xml'), 'application/octet-stream');
  assert.equal(storageContentType(null), 'application/octet-stream');
  assert.equal(storageContentType('image/jpeg'), 'image/jpeg');
  assert.equal(storageContentType('application/pdf'), 'application/pdf');
});

test('subjects lose every reply/forward prefix, in any language mix', () => {
  assert.equal(cleanSubject('Re: Fwd: Sleutel bestellen'), 'Sleutel bestellen');
  assert.equal(cleanSubject('AW: WG: RE[2]: Offerte'), 'Offerte');
  assert.equal(cleanSubject('Antw: Doorst: Vraag'), 'Vraag');
  assert.equal(cleanSubject('Reparatie sleutel'), 'Reparatie sleutel');
});

test('our domains: explicit setting wins, else the forwarding address; unknown stays empty (never guessed)', () => {
  assert.deepEqual(receiveDomains('in.example-shop.nl, @Example-Shop.nl', 'crm@in.other.nl'), ['in.example-shop.nl', 'example-shop.nl']);
  assert.deepEqual(receiveDomains(undefined, 'CRM@in.example-shop.nl'), ['in.example-shop.nl']);
  assert.deepEqual(receiveDomains('', ''), []);
  assert.deepEqual(receiveDomains(undefined, 'not-an-address'), []);
});

test('a mail is ours when the envelope, To or Cc names one of our domains', () => {
  const mail = { to: ['info@example-shop.nl'], cc: [], receivedFor: ['crm@in.example-shop.nl'] };
  assert.equal(addressedToUs(mail, ['in.example-shop.nl']), true);
  assert.equal(addressedToUs(mail, ['example-shop.nl', 'other.nl']), true);
  assert.equal(addressedToUs(mail, ['autosleutel24.nl']), false);
  assert.equal(addressedToUs(mail, []), false);
  /* A forwarded mail keeps the customer's original To:, so the envelope alone must be enough. */
  assert.equal(addressedToUs({ to: ['someone@else.nl'], cc: [], receivedFor: ['crm@in.example-shop.nl'] }, ['in.example-shop.nl']), true);
});

test('Message-ID as a key is the same however a source writes it', () => {
  assert.equal(normaliseMessageId('<ABC.123@Mail.Example.com>'), 'abc.123@mail.example.com');
  assert.equal(normaliseMessageId(' abc.123@mail.example.com '), 'abc.123@mail.example.com');
  assert.equal(normaliseMessageId(''), null);
  assert.equal(normaliseMessageId(null), null);
  assert.equal(normaliseMessageId('<no-at-sign>'), null);
  assert.equal(normaliseMessageId('<a b@c>'), null);
});

test('only id-shaped strings reach a Resend URL', () => {
  assert.equal(isResendId('4ef9a417-02e9-4d39-ad75-9611e0fcc33c'), true);
  assert.equal(isResendId('../emails'), false);
  assert.equal(isResendId('a?b=c'), false);
  assert.equal(isResendId(42), false);
  assert.equal(isResendId(''), false);
});
