import assert from 'node:assert/strict';
import test from 'node:test';
import { taskAttachments } from '../src/application/attachmentDeletion.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { syncAttachmentDeletions } from '../src/sync/webdav/attachmentDeletions.ts';

test('only files under files/ qualify, and an archived link makes a file shared', () => {
  const collection = emptyCollection();
  collection['todo.txt'] = 'Review file:files/work/note%20A.txt file:files/shared.txt file:file-outside.txt';
  collection['done.txt'] = 'x 2026-12-20 Previous file:files/Shared.txt';
  assert.deepEqual(taskAttachments(collection, readRecords(collection).find(({ file }) => file === 'todo.txt')), [
    { path: 'files/work/note A.txt', shared: false },
    { path: 'files/shared.txt', shared: true },
  ]);
});

test('attachment deletion waits for Undo and fresh lists and keeps replaced or newly linked files', async () => {
  const collection = emptyCollection();
  const files = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"list"' }]));
  let journal = decodeJournal({
    format: 1, revision: 1, token: 'test', snapshot: { collection, undo: null }, pending: [],
    webdav: { account: { endpoint: 'https://files.example.test/', username: 'test' }, files },
    attachmentDeletions: [
      { path: 'files/during-undo.txt', version: '"one"', ready: false },
      { path: 'files/relinked.txt', version: '"two"', ready: true },
      { path: 'files/replaced.txt', version: '"three"', ready: true },
      { path: 'files/untouched.txt', version: '"four"', ready: true },
    ],
  });
  const transport = async ({ file }) => file === 'done.txt'
    ? { status: 200, text: 'x 2026-12-20 Linked elsewhere file:files/relinked.txt', etag: '"new"' }
    : { status: 304 };
  const store = {
    read: async () => journal,
    compareAndWrite: async (expected, next) => {
      assert.equal(journal.revision, expected);
      journal = decodeJournal(next);
      return { saved: true, current: journal };
    },
  };
  const calls = [];
  const warning = await syncAttachmentDeletions(store, transport, {
    deleteAttachment: async (path, version) => {
      calls.push([path, version]);
      return path.endsWith('untouched.txt');
    },
  }, false, () => {});

  assert.deepEqual(calls, [['files/replaced.txt', '"three"'], ['files/untouched.txt', '"four"']]);
  assert.match(warning, /relinked\.txt, files\/replaced\.txt/u);
  assert.deepEqual(journal.attachmentDeletions.map(({ path }) => path), ['files/during-undo.txt']);
});
