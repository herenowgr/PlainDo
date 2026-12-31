// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureInInbox } from '../src/application/inboxFlow.ts';
import { moveInboxAction } from './inboxMove.mjs';
import { closeRecordChange } from '../src/application/recordLifecycle.ts';
import { activateTicklers } from '../src/application/ticklers.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { decodeJournal, journalChange, openJournal, sameCollectionSnapshot } from '../src/repository/localJournal.ts';
import { nativeJournalStore } from '../src/platform/journalStore.ts';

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

test('keeps tickler activation in one pending operation', async () => {
  const store = memoryStore();
  const origin = { collection: { ...emptyCollection(), 'ticklers.txt': 'Renew t:2026-12-11\n' }, undo: null };
  const initial = await openJournal(store, () => origin);
  const { collection } = activateTicklers(origin.collection, '2026-12-11');
  const next = journalChange(initial, { ...origin, collection }, 'activateTicklers');
  await store.compareAndWrite(initial.revision, next);
  const reloaded = await store.read();
  assert.deepEqual(reloaded.pending, [{
    revision: 1, kind: 'activateTicklers',
    files: ['inbox.txt', 'ticklers.txt'].map((file) => ({ file, before: origin.collection[file], after: collection[file] })),
  }]);
});

test('native folder reads reuse a confirmed snapshot and validate changed bytes', async (t) => {
  const current = { format: 1, revision: 0, token: 'seed', pending: [], snapshot: { collection: emptyCollection(), undo: null } };
  const answers = [
    { stamp: 'first', current }, { stamp: 'first', unchanged: true },
    { stamp: 'changed', current: { ...current, pending: null } },
  ];
  const stamps = [];
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { __TAURI_INTERNALS__: { async invoke(command, { scope, knownStamp }) {
    assert.equal(command, 'read_local_journal');
    assert.equal(scope, 'local');
    stamps.push(knownStamp);
    return answers.shift();
  } } };
  const store = nativeJournalStore('local');
  assert.equal(await store.read(), current);
  assert.equal(await store.read(), current);
  await assert.rejects(store.read(), /journal could not be read/u);
  assert.deepEqual(stamps, ['', 'first', 'first']);
});

test('native folder writes validate before commit and adopt compact success or the winning revision', async (t) => {
  const current = { format: 1, revision: 0, token: 'seed', pending: [], snapshot: { collection: emptyCollection(), undo: null } };
  const next = journalChange(current, { ...current.snapshot, collection: { ...emptyCollection(), 'inbox.txt': 'Saved\n' } }, 'edit');
  const winner = { ...next, token: 'winner' };
  const answers = [{ saved: true }, { saved: false, current: winner }];
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { __TAURI_INTERNALS__: { async invoke(command, args) {
    assert.equal(command, 'commit_local_journal');
    assert.deepEqual(args, { scope: 'local', expected: 0, next, omitSavedCurrent: true });
    return answers.shift();
  } } };
  const store = nativeJournalStore('local');
  await assert.rejects(store.compareAndWrite(0, { ...next, pending: null }), /journal could not be read/u);
  assert.equal(answers.length, 2);
  assert.deepEqual(await store.compareAndWrite(0, next), { saved: true, current: next });
  assert.deepEqual(await store.compareAndWrite(0, next), { saved: false, current: winner });
});
