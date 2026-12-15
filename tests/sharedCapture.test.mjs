// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareSharedRecord, sharedCaptureDraft } from '../src/application/sharedCapture.ts';
import { parseRecord } from '../src/core/parser/parseDocument.ts';

test('share text imports HTTP links as metadata and keeps metadata-like content as text', () => {
  const { description, links } = sharedCaptureDraft('Σημείωση\n@home id:external https://example.test/a https://example.test/a', []);
  const { raw } = prepareSharedRecord(description, links, [], new Set(), '2026-12-11');
  const parsed = parseRecord(raw);
  assert.equal(parsed.description, 'Σημείωση @ home id: external');
  assert.deepEqual(parsed.metadata, [{ key: 'url', value: 'https://example.test/a' }]);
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
