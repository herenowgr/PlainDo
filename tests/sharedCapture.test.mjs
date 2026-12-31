// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareSharedRecord, sharedCaptureDraft } from '../src/application/sharedCapture.ts';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';

test('share text imports HTTP links as metadata and keeps metadata-like content as text', () => {
  const { description, links } = sharedCaptureDraft('Σημείωση\n@home id:external https://example.test/a https://example.test/a', []);
  const { raw } = prepareSharedRecord(description, links, [], new Set(), '2026-12-11');
  const parsed = parseRecord(raw);
  assert.equal(parsed.description, 'Σημείωση @ home id: external');
  assert.deepEqual(parsed.metadata, [{ key: 'url', value: 'https://example.test/a' }]);
});

test('a label next to a shared URL keeps the link and nested tags stay plain', () => {
  const url = 'https://example.test/agenda?next=https://example.test/later#today';
  const { description, links } = sharedCaptureDraft('Link:' + url + ' Contact:@jane ++Plan.txt after: after:id', []);
  const { raw } = prepareSharedRecord(description, links, [], new Set(), '2026-12-11');
  const parsed = parseRecord(raw);
  assert.equal(parsed.description, 'Link: Contact: @ jane + + Plan.txt after : after :id');
  assert.deepEqual(parsed.metadata, [{ key: 'url', value: url }]);
  assert.deepEqual(parsed.projects, []);
  assert.deepEqual(parsed.contexts, []);
});

test('shared attachments keep their staged identities and receive separate collection paths', () => {
  const files = [{ id: 'first', name: 'My note%41.txt' }, { id: 'second', name: 'My note%41.txt' }];
  const { description, links } = sharedCaptureDraft('', files);
  const { raw, uploads } = prepareSharedRecord(description, links, files, new Set(['files/My-note%2541.txt']), '2026-12-11');
  assert.deepEqual(uploads, [
    { id: 'first', path: 'files/My-note%2541-2.txt', state: 'queued' },
    { id: 'second', path: 'files/My-note%2541-3.txt', state: 'queued' },
  ]);
  assert.deepEqual(parseRecord(raw).metadata.map(({ value }) => value), uploads.map(({ path }) => path));
});

test('preserves a supplied subject once, without interpreting it as GTD metadata', () => {
  const subject = 'Print proof +kitchen';
  const url = 'https://example.test/a';
  const body = `Friday morning ${url}`;
  const { description, links } = sharedCaptureDraft(body, [], subject);
  assert.equal(description, `${subject} — Friday morning`);
  assert.deepEqual(links, [url]);
  const { raw } = prepareSharedRecord(description, links, [], new Set(), '2026-12-11');
  assert.equal(parseRecord(raw).description, 'Print proof + kitchen — Friday morning');
  assert.deepEqual(parseRecord(raw).projects, []);
  assert.equal(sharedCaptureDraft(`${subject}\r\n${body}`, [], subject).description, `${subject} Friday morning`);
  assert.equal(sharedCaptureDraft('', [], subject).description, subject);
  assert.equal(sharedCaptureDraft(url, [], subject).description, subject);
  assert.deepEqual(sharedCaptureDraft(`${url}\nDetails`, [], url), { description: `${url} — Details`, links: [url] });
});

test('preserves international numbers in shared text without turning external labels into projects', () => {
  const { description, links } = sharedCaptureDraft('Try +44 or +302101234567 about +2027Plan', [], 'Call +30 210 1234567');
  const { raw } = prepareSharedRecord(description, links, [], new Set(), '2026-12-11');
  const parsed = parseRecord(raw);
  assert.equal(parsed.description, 'Call +30 210 1234567 — Try +44 or +302101234567 about + 2027Plan');
  assert.deepEqual(parsed.projects, []);
});
