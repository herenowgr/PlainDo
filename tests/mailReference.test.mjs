import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRecord } from '@plaindo/gtdtxt-core';
import { mailReference } from '../src/application/mailReference.ts';

test('a calendar title returned to a list can retain its original mail reference', () => {
  assert.deepEqual(mailReference('Review the kitchen invoice — Open in Thunderbird (mid: abc123@example.org)'),
    { title: 'Review the kitchen invoice', messageId: 'abc123@example.org', client: 'Thunderbird' });
});

test('the GTD parser keeps the Thunderbird reference in the plain description', () => {
  const description = 'Ανανέωση συμβολαίου — Open in Thunderbird (mid:abc123@example.org)';
  const record = parseRecord(`2026-12-21 ${description}`, 'inbox.txt');
  assert.equal(record.description, description);
  assert.deepEqual(record.metadata, []);
  assert.deepEqual(record.contexts, []);
  assert.deepEqual(mailReference(description), { title: 'Ανανέωση συμβολαίου', messageId: 'abc123@example.org', client: 'Thunderbird' });
});

test('decodes supported atom punctuation exactly once and leaves ordinary text and malformed references alone', () => {
  assert.deepEqual(mailReference('Reply — Open in Thunderbird (mid:a%2Bb%25odd@%5B127.0.0.1%5D)'),
    { title: 'Reply', messageId: 'a+b%odd@[127.0.0.1]', client: 'Thunderbird' });
  for (const description of [
    'Ordinary text (mid:abc123@example.org)',
    'Reply — Open in Thunderbird (mid:a%252F@example.org)',
    'Reply — Open in Thunderbird (mid:a%0A@example.org)',
    'Reply — Open in Thunderbird (mid:a@example.org) trailing text',
  ]) {
    assert.equal(mailReference(description), undefined);
  }
});

test('entries saved with the earlier Greek label keep their link', () => {
  assert.deepEqual(mailReference('Contract renewal — Άνοιγμα στο Thunderbird (mid:abc123@example.org)'),
    { title: 'Contract renewal', messageId: 'abc123@example.org', client: 'Thunderbird' });
});

test('a MailCraft entry names its own application', () => {
  assert.deepEqual(mailReference('Your invoice — Open in MailCraft (mid:sample.3@lumen.example)'),
    { title: 'Your invoice', messageId: 'sample.3@lumen.example', client: 'MailCraft' });
  assert.equal(mailReference('Your invoice — Open in Outlook (mid:sample.3@lumen.example)'), undefined);
});
