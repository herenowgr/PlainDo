// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureInInbox, moveInboxAction } from '../src/application/inboxFlow.ts';
import { closeRecordChange } from '../src/application/recordLifecycle.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { decodeJournal, journalChange, openJournal, sameCollectionSnapshot } from '../src/repository/localJournal.ts';

function memoryStore() {
  let head = null;
  return {
    async read() { return head; },
    async compareAndWrite(expected, next) {
      if ((head?.revision ?? null) !== expected) return { saved: head?.token === next.token, current: head };
      head = decodeJournal(JSON.parse(JSON.stringify(next)));
      return { saved: true, current: head };
    },
  };
}

test('allows an acknowledged device-folder revision without rebasing changed collection data', () => {
  const collection = { ...emptyCollection(), 'done.txt': 'x 2026-12-11 Finished\n' };
  const account = { endpoint: 'C:/Fixture', username: '' };
  const snapshot = { collection, undo: { collection: emptyCollection(), message: 'Archived 1 item' } };
  const previous = { snapshot, revision: 3, token: 'edit', webdav: { account }, pending: ['archive'] };
  const acknowledged = { ...previous, revision: 4, token: 'sync', pending: [] };
  assert.equal(sameCollectionSnapshot(previous, acknowledged), true);
  assert.equal(sameCollectionSnapshot(previous, { ...acknowledged, snapshot: { ...snapshot, undo: null } }), false);
  assert.equal(sameCollectionSnapshot(previous, { ...acknowledged, snapshot: { ...snapshot, collection: emptyCollection() } }), false);
  assert.equal(sameCollectionSnapshot(previous, { ...acknowledged, webdav: { account: { ...account, endpoint: 'C:/Other' } } }), false);
});

test('initializes one journal and preserves a previously saved snapshot during concurrent open', async () => {
  const store = memoryStore();
  const seed = { collection: { ...emptyCollection(), 'inbox.txt': 'Old preview data' }, undo: null };
  const [first, second] = await Promise.all([openJournal(store, () => seed), openJournal(store, () => seed)]);
  assert.equal(first.revision, 0);
  assert.equal(first.token, second.token);
  assert.equal(first.snapshot.collection['inbox.txt'], 'Old preview data');
  assert.deepEqual(first.pending, []);
  await openJournal(store, () => { throw new Error('Legacy state should not be read again'); });
});

test('stages both halves of a move together and drops an unsent change when it is undone', async () => {
  const store = memoryStore();
  const origin = { collection: captureInInbox(emptyCollection(), 'Κλείσε ραντεβού', '2026-12-11'), undo: null };
  const initial = await openJournal(store, () => origin);
  const [source] = readRecords(origin.collection);
  const moved = moveInboxAction(origin.collection, source, { description: source.record.description, threshold: '', removeIncompatible: false });
  const change = journalChange(initial, { collection: moved, undo: { collection: origin.collection, message: 'Moved' } }, 'edit');
  const committed = await store.compareAndWrite(initial.revision, change);
  assert.equal(committed.saved, true);
  const reloaded = await openJournal(store, () => origin);
  assert.equal(reloaded.snapshot.collection['inbox.txt'], '');
  assert.equal(reloaded.snapshot.collection['todo.txt'], '2026-12-11 Κλείσε ραντεβού');
  assert.deepEqual(reloaded.pending[0].files.map(({ file }) => file), ['inbox.txt', 'todo.txt']);
  const undone = journalChange(reloaded, origin, 'undo');
  assert.deepEqual(undone.pending, []);
  assert.deepEqual(undone.snapshot, origin);
  const inverse = journalChange({ ...reloaded, pending: [] }, origin, 'undo');
  assert.equal(inverse.pending[0].kind, 'undo');
  assert.equal(inverse.pending[0].files[0].before, '');
});

test('keeps archive and successor changes in a single pending operation', async () => {
  const store = memoryStore();
  const origin = { collection: { ...emptyCollection(), 'todo.txt': 'Water plants rec:3d' }, undo: null };
  const initial = await openJournal(store, () => origin);
  const [source] = readRecords(origin.collection);
  const { collection, proof } = closeRecordChange(origin.collection, source, {
    outcome: 'completed', date: '2026-12-11', archiveCompleted: true,
  });
  const change = journalChange(initial, {
    collection, occurrences: [proof], undo: { collection: origin.collection, message: 'Completed' },
  }, 'edit');
  await store.compareAndWrite(initial.revision, change);
  const reloaded = await store.read();
  assert.deepEqual(reloaded.pending.map((entry) => entry.files.map(({ file }) => file)), [['todo.txt', 'done.txt']]);
  assert.match(reloaded.snapshot.collection['todo.txt'], /t:2026-12-14$/u);
  assert.match(reloaded.snapshot.collection['done.txt'], /^x 2026-12-11 /u);
  assert.deepEqual(reloaded.snapshot.occurrences, [proof]);
  assert.throws(() => decodeJournal({ ...reloaded, revision: 0 }), /could not be read/u);
  const unrelated = { ...reloaded.snapshot.collection, 'done.txt': 'x Changed outside the journal' };
  assert.throws(() => decodeJournal({ ...reloaded, snapshot: { ...reloaded.snapshot, collection: unrelated } }), /do not match/u);
});
