// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { waitingFile } from '../src/application/attachments.ts';
import { sortArchiveText } from '../src/application/recordLifecycle.ts';
import { memoryChecklistFiles } from '../src/application/checklists.ts';
import {
  changeUploadDestination, finishReview, persist,
  saveReviewRequest, saveTransfer, saveViews, saveWeeklyReview, settleAttachmentJobs, writeContext,
} from '../src/application/collectionWrites.ts';
import { addContext } from '../src/application/contextCatalog.ts';
import { readReviewSession, weeklyOccurrenceKey, writeReviewSession } from '../src/application/weeklyReviewSession.ts';
import { weeklyReview } from '../src/core/models/weeklyReview.ts';
import { advanceJournal, decodeJournal } from '../src/repository/localJournal.ts';

const today = () => '2026-12-18';
const account = { endpoint: 'https://dav.test/gtd/', username: 'test' };
const initial = {
  format: 1, revision: 0, token: 'initial', pending: [],
  snapshot: { collection: emptyCollection(), undo: null },
  webdav: { account, files: Object.fromEntries(Object.entries(emptyCollection()).map(([file, text]) => [file, { text }])) },
};
const upload = { id: '32fd73bb-fd52-4446-bc36-7feef51ebc91', path: 'files/notes.txt', state: 'queued' };
const unused = { ...upload, id: 'c5bfb519-aef2-4e51-9582-1c08e71116b7', path: 'files/unused.txt' };
const deletion = { path: upload.path, version: '"1"', ready: false };
const linkedRow = 'Notes file:files/notes.txt\n';
const noop = () => {};

function windowStore(head = initial, ...responses) {
  const calls = [];
  const received = [];
  let reads = 0;
  let commits = 0;
  return {
    calls, received,
    get head() { return head; },
    get reads() { return reads; },
    get commits() { return commits; },
    onJournal: (current) => received.push(current),
    async read() { reads++; return head; },
    async compareAndWrite(revision, proposal) {
      calls.push({ revision, proposal });
      const response = responses.shift();
      if (response === 'throw-before') throw new Error('Write failed');
      if (typeof response === 'function') head = response(head);
      if (head.revision !== revision) return { saved: head.token === proposal.token, current: head };
      head = proposal;
      commits++;
      if (response === 'throw-after') throw new Error('Response lost');
      return { saved: true, current: head };
    },
  };
}

function withInbox(journal, text) {
  return { ...journal.snapshot, collection: { ...journal.snapshot.collection, 'inbox.txt': text } };
}

test('a concurrent journal edit prevents a stale archive sort from replacing any list', async () => {
  const text = 'x 2026-03-02 Second\nx 2026-03-01 First\n';
  const collection = { ...emptyCollection(), 'done.txt': text };
  const opened = { ...initial, snapshot: { collection, undo: null } };
  const sorted = { collection: { ...collection, 'done.txt': sortArchiveText(text) }, undo: { collection, message: 'Sorted done.txt by date' } };
  for (const storage of ['folder', 'webdav']) {
    for (const file of ['done.txt', 'inbox.txt']) {
      const current = advanceJournal(opened, {
        snapshot: { collection: { ...collection, [file]: collection[file] + 'External edit\n' }, undo: null },
      });
      const store = windowStore(opened, () => current);
      assert.equal(await save(store, sorted, { storage, preflightFolderWrite: noop }, { journal: opened }), false);
      assert.equal(store.commits, 0);
      assert.deepEqual(store.head, current);
      assert.deepEqual(store.received, [current]);
    }
  }
});

function save(store, change, services = {}, { journal = initial, kind = 'edit', staged = [], shareId, deletions = [] } = {}) {
  return persist(store, journal, change, kind, staged, shareId, deletions, {
    storage: 'webdav', isDesktop: false,
    preflightFolderWrite: async () => assert.fail('Unexpected preflight'),
    onJournal: store.onJournal, followReminders: noop, ...services,
  });
}

const refresh = (head) => advanceJournal(head, {});
const acknowledge = (head) => ({ ...refresh(head), token: head.token });
const otherEdit = (head) => advanceJournal(head, { snapshot: withInbox(head, 'Other window\n') });

test('two windows preserve the winning head for a fixed edit and rebuild a computed edit', async () => {
  const store = windowStore(initial, otherEdit, otherEdit);
  assert.equal(await save(store, withInbox(initial, 'This window\n'), { storage: 'folder' }), false);
  assert.deepEqual(store.received, [store.head]);
  assert.equal(store.calls.length, 1);
  const bases = [];
  assert.equal(await save(store, (base) => {
    bases.push(base.revision);
    return withInbox(base, base.snapshot.collection['inbox.txt'] + 'This window\n');
  }, { storage: 'folder' }), true);
  assert.deepEqual(bases, [1, 2]);
  assert.equal(store.head.snapshot.collection['inbox.txt'], 'Other window\nThis window\n');
  assert.equal(store.received[1].revision, 2);
});

test('folder and desktop writes keep their own attempt and fixed-edit token rules', async () => {
  for (const [storage, isDesktop, race, attempts, saved] of [
    ['webdav', false, acknowledge, 1, false],
    ['webdav', true, refresh, 1, false],
    ['webdav', true, acknowledge, 2, true],
    ['folder', false, refresh, 2, true],
    ['folder', true, refresh, 4, false],
    ['webdav', true, acknowledge, 4, false],
  ]) {
    const store = windowStore(initial, ...Array(attempts === 2 ? 1 : attempts).fill(race));
    assert.equal(await save(store, withInbox(initial, 'Saved\n'), { storage, isDesktop, preflightFolderWrite: noop }), saved);
    assert.equal(store.calls.length, attempts);
    assert.equal(new Set(store.calls.map(({ proposal }) => proposal.token)).size, attempts);
    assert.equal(store.received.at(-1), store.head);
  }
  for (const [storage, attempts] of [['webdav', 1], ['folder', 4]]) {
    const store = windowStore(initial, ...Array(4).fill(otherEdit));
    assert.equal(await save(store, (base) => withInbox(base, 'Computed\n'), { storage }), false);
    assert.equal(store.calls.length, attempts);
  }
});

test('a folder fixed edit refuses an account switch and a no-change build adopts the head', async () => {
  const changeAccount = (head) => advanceJournal(head, {
    webdav: { ...head.webdav, account: { ...account, endpoint: 'C:/Fixture' } },
  });
  const store = windowStore(initial, changeAccount);
  assert.equal(await save(store, withInbox(initial, 'New\n'), { storage: 'folder' }), false);
  assert.equal(store.calls.length, 1);
  assert.deepEqual(store.received, [store.head]);
  assert.equal(await save(store, (head) => head.snapshot, { followReminders: () => assert.fail('No edit saved') }), true);
  assert.equal(store.calls.length, 1);
  assert.deepEqual(store.received, [store.head, store.head]);
});

test('Desktop folder preflight runs before writes and repeats only for rebuilt edits', async () => {
  for (const recompute of [false, true]) {
    const store = windowStore(initial, refresh);
    const preflights = [];
    const change = recompute ? (base) => withInbox(base, linkedRow) : withInbox(initial, linkedRow);
    assert.equal(await save(store, change, {
      storage: 'folder', isDesktop: true,
      async preflightFolderWrite(endpoint, files) { preflights.push([store.calls.length, endpoint, files]); },
    }), true);
    assert.deepEqual(preflights, [[0, account.endpoint, ['inbox.txt']],
      ...(recompute ? [[1, account.endpoint, ['inbox.txt']]] : [])]);
  }
});

test('lost answer accepts one share and queues one edit, with cleanup after head and reminders', async () => {
  const store = windowStore(initial, 'throw-after');
  const events = [];
  const services = {
    onJournal(current) { assert.equal(current, store.head); events.push('head'); },
    followReminders() { events.push('reminders'); },
    async discard(id) { events.push(id); throw new Error('Cleanup failed'); },
  };
  const options = { staged: [upload, unused], shareId: 'share-1' };
  const change = withInbox(initial, linkedRow);
  assert.equal(await save(store, change, services, options), true);
  assert.equal(store.commits, 1);
  assert.equal(store.calls.length, 2);
  assert.equal(store.calls[0].proposal, store.calls[1].proposal);
  assert.equal(store.calls[0].revision, store.calls[1].revision);
  assert.equal(store.head.pending.length, 1);
  assert.deepEqual(store.head.uploads, [upload]);
  assert.deepEqual(store.head.acceptedShares, ['share-1']);
  assert.deepEqual(events, ['head', 'reminders', unused.id]);

  assert.equal(await save(store, () => assert.fail('Accepted share rebuilt'), services, options), true);
  assert.equal(store.calls.length, 2);
  assert.deepEqual(events, ['head', 'reminders', unused.id, 'head']);
  assert.equal(await save(store, change, services, options), true);
  assert.equal(store.calls.length, 3);
  assert.deepEqual(events, ['head', 'reminders', unused.id, 'head', 'head']);
});

test('a replaced editor import is discarded only after the new link is committed', async () => {
  const store = windowStore(initial, 'throw-before', 'throw-before');
  const discarded = [];
  const services = { async discard(id) { discarded.push(id); } };
  const change = withInbox(initial, linkedRow);
  const options = { staged: [unused, upload] };
  await assert.rejects(save(store, change, services, options), /Write failed/u);
  assert.deepEqual(discarded, []);
  assert.equal(store.head, initial);

  assert.equal(await save(store, change, services, options), true);
  assert.equal(store.head.snapshot.collection['inbox.txt'], linkedRow);
  assert.deepEqual(store.head.uploads, [upload]);
  assert.deepEqual(discarded, [unused.id]);
});

test('unused uploads are discarded only after a successful write', async () => {
  const services = { discard: () => assert.fail('Discarded before success') };
  const journal = { ...initial, uploads: [unused] };
  const conflict = windowStore(journal, otherEdit);
  assert.equal(await save(conflict, withInbox(journal, 'New\n'), services, { journal }), false);
  assert.deepEqual(conflict.head.uploads, [unused]);
  assert.deepEqual(conflict.received, [conflict.head]);
  const failure = windowStore(initial, 'throw-before', 'throw-before');
  await assert.rejects(save(failure, withInbox(initial, 'New\n'), services, { staged: [unused] }), /Write failed/u);
  assert.equal(failure.calls.length, 2);
  assert.equal(failure.calls[0].proposal, failure.calls[1].proposal);
  assert.equal(failure.commits, 0);

  const success = windowStore(journal);
  const discarded = [];
  assert.equal(await save(success, withInbox(journal, 'New\n'), {
    async discard(id) { discarded.push([id, success.head]); },
  }, { journal }), true);
  assert.deepEqual(success.head.uploads, []);
  assert.deepEqual(discarded, [[unused.id, success.head]]);
});

test('a reminder failure reports separately after a single durable capture with Undo', async () => {
  for (const isDesktop of [true, false]) {
    const store = windowStore();
    const changed = { ...withInbox(initial, 'Flight\n'), undo: { collection: initial.snapshot.collection, message: 'Added' } };
    const events = [];
    assert.equal(await save(store, changed, {
      isDesktop,
      followReminders() { events.push('reminders'); throw new DOMException('Full', 'QuotaExceededError'); },
      onReminderError() { events.push('warning'); },
      async discard(id) { events.push(id); },
    }, { staged: [unused] }), true);
    assert.deepEqual(events, ['reminders', 'warning', unused.id]);
    assert.equal(store.commits, 1);
    assert.deepEqual(store.received, [store.head]);
    assert.deepEqual(store.head.snapshot, changed);
    assert.equal(await save(store, initial.snapshot, {}, { journal: store.head, kind: 'undo' }), true);
    assert.deepEqual(store.head.pending, []);
  }
});

test('Undo removes an unsent edit and follows its reminders after receiving the head', async () => {
  const store = windowStore();
  const changed = { ...withInbox(initial, 'New\n'), undo: { collection: initial.snapshot.collection, message: 'Added' } };
  assert.equal(await save(store, changed), true);
  const journal = store.head;
  assert.equal(await save(store, initial.snapshot, {
    followReminders(before, after, undo) {
      assert.equal(store.received.at(-1), store.head);
      assert.equal(before, changed.collection);
      assert.equal(after, initial.snapshot.collection);
      assert.equal(undo, true);
    },
  }, { journal, kind: 'undo' }), true);
  assert.deepEqual(store.head.pending, []);
  assert.equal(store.head.snapshot, initial.snapshot);
});

test('cancelling a waiting upload strips pending links and retains the file for Undo', async () => {
  const store = windowStore();
  await save(store, withInbox(initial, linkedRow), {}, { staged: [upload] });
  const journal = store.head;
  const snapshot = { ...withInbox(journal, 'Notes\n'), undo: { collection: journal.snapshot.collection, message: 'File deleted' } };
  const job = { ...deletion, version: waitingFile };
  assert.equal(await save(store, snapshot, { discard: () => assert.fail('Undo still needs the file') },
    { journal, deletions: [job] }), true);
  assert.deepEqual(store.head.uploads, [upload]);
  assert.equal(store.head.attachmentDeletions, undefined);
  assert.ok(store.head.pending.every(({ files }) => files.every(({ before, after }) => ![before, after].some((text) => text.includes('file:')))));
});

test('ready deletion rejects a new link and another row prevents queuing a deletion', async () => {
  const ready = { ...initial, attachmentDeletions: [{ ...deletion, ready: true }] };
  const blocked = windowStore(ready);
  await assert.rejects(save(blocked, withInbox(ready, linkedRow), {}, { journal: ready }), /A file is being deleted/u);
  assert.equal(blocked.calls.length, 0);
  const shared = { ...initial, snapshot: withInbox(initial, linkedRow + 'Other file:files/notes.txt\n') };
  const store = windowStore(shared);
  const change = withInbox(shared, 'Notes\nOther file:files/notes.txt\n');
  assert.equal(await save(store, change, {}, { journal: shared, deletions: [deletion] }), true);
  assert.deepEqual(store.head.attachmentDeletions, []);
});

test('a missing case variant does not block unrelated edits while an older deletion awaits sync', async () => {
  const sibling = 'Other file:files/NOTES.txt\n';
  const services = { storage: 'folder', isDesktop: true, attachmentRoot: '/docs', preflightFolderWrite: noop,
    sameFile: async () => { throw new Error('File no longer available'); } };
  for (const ready of [false, true]) {
    const journal = { ...initial, snapshot: withInbox(initial, sibling), attachmentDeletions: [{ ...deletion, ready }] };
    const store = windowStore(journal);
    assert.equal(await save(store, withInbox(journal, sibling + 'Buy bread\n'), services, { journal }), true);
    assert.deepEqual(store.head.attachmentDeletions, journal.attachmentDeletions);
    for (const added of ['New file:files/Notes.txt', 'New file:files/NOTES.txt']) {
      await assert.rejects(save(windowStore(journal), withInbox(journal, sibling + added), services, { journal }), /File no longer available/);
    }
  }
  const journal = { ...initial, snapshot: withInbox(initial, linkedRow + sibling) };
  await assert.rejects(save(windowStore(journal), withInbox(journal, sibling), services, { journal, deletions: [deletion] }),
    /File no longer available/);
});

test('local deletion jobs keep distinct case variants across saves, Undo and reload', async () => {
  const root = '/docs';
  const other = { ...deletion, path: 'files/Notes.txt' };
  const sibling = 'Other file:files/Notes.txt\n';
  const snapshot = withInbox(initial, linkedRow + sibling);
  const files = Object.fromEntries(Object.entries(snapshot.collection).map(([file, text]) => [file, { text, etag: '"list"' }]));
  const journal = { ...initial, snapshot, webdav: { account: { endpoint: root, username: '' }, files } };
  const store = windowStore(journal);
  const services = { storage: 'folder', isDesktop: true, attachmentRoot: root, sameFile: async () => false, preflightFolderWrite: noop };
  const first = withInbox(journal, sibling);
  await save(store, first, services, { journal, deletions: [deletion] });
  assert.deepEqual(store.head.attachmentDeletions, [deletion]);
  await save(store, withInbox(store.head, ''), services, { journal: store.head, deletions: [other] });
  assert.deepEqual(decodeJournal(store.head).attachmentDeletions, [deletion, other]);
  assert.throws(() => decodeJournal({ ...store.head, attachmentDeletions: [deletion, deletion] }), /journal/);
  assert.throws(() => decodeJournal({ ...store.head, webdav: { files, account } }), /journal/);
  await save(store, first, services, { journal: store.head, kind: 'undo' });
  assert.deepEqual(store.head.attachmentDeletions, [deletion]);
  const ready = { ...store.head, attachmentDeletions: [{ ...deletion, ready: true }] };
  await assert.rejects(save(windowStore(ready), withInbox(ready, sibling + 'Edit'), { ...services, sameFile: async () => true },
    { journal: ready }), /A file is being deleted/);
  await assert.rejects(save(windowStore(journal), first, { ...services, sameFile: async () => true },
    { journal, deletions: [deletion] }), /Another item links/);
  const relinked = windowStore(journal, head => advanceJournal(head, { snapshot: withInbox(head, linkedRow + sibling + linkedRow) }));
  assert.equal(await save(relinked, first, services, { journal, deletions: [deletion] }), false);
  assert.equal(relinked.commits, 0);
});

const view = { id: 'today', name: 'Today', icon: 'list', color: 'petrol', pinned: false, filters: {} };
const collision = { ...initial, uploads: [{ ...upload, state: 'collision' }] };
const settings = { enabled: true, day: 5, path: 'template', reset: true };

for (const { name, journal = initial, run, error, verify } of [
  { name: 'views', run: (store) => saveViews(store, initial, [view], store.onJournal),
    verify: (head) => assert.deepEqual(head.views.items, [view]) },
  { name: 'context', run: (store) => writeContext(store, initial, (head) => addContext(head, '@studio'), store.onJournal),
    error: /Review the context/u, verify: (head) => assert.deepEqual(head.contexts.pending, ['studio']) },
  { name: 'review settings', run: (store) => saveWeeklyReview(store, settings, today, store.onJournal),
    error: /Try saving Weekly Review again/u, verify: (head) => {
      assert.match(head.snapshot.collection['todo.txt'], /Weekly Review/u);
      assert.equal(head.snapshot.undo, null);
    } },
  { name: 'upload destination', journal: collision,
    run: (store) => changeUploadDestination(store, collision, upload.id, 'files/renamed.txt', store.onJournal),
    verify: (head) => assert.deepEqual(head.uploads, [{ ...upload, path: 'files/renamed.txt' }]) },
  { name: 'transfer', run: (store) => saveTransfer(store, (head) => advanceJournal(head, { projectIcons: { sample: 'star' } }), store.onJournal),
    error: /saving the transfer/u, verify: (head) => assert.deepEqual(head.projectIcons, { sample: 'star' }) },
]) {
  const limit = name === 'transfer' ? 8 : 1;
  test(name + ' saves and retries the identical proposal only once on a thrown write', async () => {
    for (const [responses, attempts] of [[[], 1], [['throw-after'], 2], [['throw-before'], 2]]) {
      const store = windowStore(journal, ...responses);
      await run(store);
      assert.equal(store.commits, 1);
      assert.equal(store.calls.length, attempts);
      if (attempts === 2) {
        assert.equal(store.calls[0].revision, store.calls[1].revision);
        assert.equal(store.calls[0].proposal, store.calls[1].proposal);
      }
      assert.deepEqual(store.received, [store.head]);
      verify(store.head);
    }
    const failure = windowStore(journal, 'throw-before', 'throw-before');
    await assert.rejects(run(failure), /Write failed/u);
    assert.equal(failure.calls.length, 2);
  });

  test(name + ' receives each winning head and respects its conflict limit', async () => {
    const store = windowStore(journal, ...Array(limit).fill(refresh));
    if (error) await assert.rejects(run(store), error);
    else assert.equal(await run(store), false);
    assert.equal(store.calls.length, limit);
    assert.deepEqual(store.received.map(({ revision }) => revision), Array.from({ length: limit }, (_, index) => index + 1));
    assert.equal(store.received.at(-1), store.head);
    assert.equal(store.commits, 0);
    if (limit > 1) {
      const lastAttempt = windowStore(journal, ...Array(limit - 1).fill(refresh));
      await run(lastAttempt);
      assert.equal(lastAttempt.calls.length, limit);
      assert.equal(lastAttempt.commits, 1);
    }
  });
}

test('context receives the changed account before rejecting and avoids an unchanged write', async () => {
  const switched = { ...initial, webdav: { ...initial.webdav, account: { ...account, username: 'other' } } };
  const store = windowStore(switched);
  await assert.rejects(writeContext(store, initial, () => assert.fail('Built against a different account'), store.onJournal), /active collection changed/u);
  assert.deepEqual(store.received, [switched]);
  assert.equal(store.calls.length, 0);
  const unchanged = windowStore();
  await writeContext(unchanged, initial, (head) => head, unchanged.onJournal);
  assert.deepEqual(unchanged.calls, []);
  assert.deepEqual(unchanged.received, []);
});

test('review request checks account and request ID on fresh reads and stops after eight conflicts', async () => {
  const request = { id: 'request' };
  for (const limit of [7, 8]) {
    const store = windowStore(initial, ...Array(limit).fill(refresh));
    const saveRequest = saveReviewRequest(store, account, undefined, request, store.onJournal);
    if (limit === 8) await assert.rejects(saveRequest, /Could not save the pending Weekly Review/u);
    else { await saveRequest; assert.equal(store.head.weeklyReviewRequest, request); }
    assert.equal(store.reads, 8);
    assert.equal(store.calls.length, 8);
    assert.equal(store.received.at(-1), store.head);
  }
  for (const [race, error] of [
    [(head) => advanceJournal(head, { webdav: { ...head.webdav, account: { ...account, username: 'other' } } }), /saved WebDAV collection changed/u],
    [(head) => advanceJournal(head, { weeklyReviewRequest: { id: 'other' } }), /pending Weekly Review changed/u],
  ]) {
    const store = windowStore(initial, race);
    await assert.rejects(saveReviewRequest(store, account, undefined, request, store.onJournal), error);
    assert.equal(store.reads, 2);
    assert.equal(store.calls.length, 1);
    assert.deepEqual(store.received, [store.head]);
  }
});

test('review request does not retry either type of thrown write', async () => {
  for (const [response, error, commits] of [['throw-before', /Write failed/u, 0], ['throw-after', /Response lost/u, 1]]) {
    const store = windowStore(initial, response);
    const request = { id: 'request' };
    await assert.rejects(saveReviewRequest(store, account, undefined, request, store.onJournal), error);
    assert.equal(store.calls.length, 1);
    assert.equal(store.commits, commits);
    assert.deepEqual(store.received, []);
  }
});

test('scheduled finish writes once and keeps the finishing marker after a conflict or thrown write', async () => {
  const setup = windowStore();
  await saveWeeklyReview(setup, settings, today, noop);
  const [row] = readRecords(setup.head.snapshot.collection);
  const session = { run: 'ab'.repeat(16), started: today(), occurrence: weeklyOccurrenceKey(weeklyReview(row)) };
  for (const [response, error, commits] of [
    [undefined, undefined, 1], [refresh, /Try finishing Weekly Review again/u, 0],
    ['throw-before', /Write failed/u, 0], ['throw-after', /Response lost/u, 1],
  ]) {
    const files = memoryChecklistFiles();
    await writeReviewSession(files, { session: null }, session);
    const store = windowStore(setup.head, response);
    const finish = () => finishReview(store, files, session.run, undefined, today, () => false, store.onJournal);
    if (error) {
      await assert.rejects(finish(), error);
      assert.equal((await readReviewSession(files)).session.finishing, true);
    } else {
      assert.equal(await finish(), true);
      assert.equal((await readReviewSession(files)).session, null);
    }
    assert.equal(store.calls.length, 1);
    assert.equal(store.commits, commits);
    assert.deepEqual(store.received, typeof response === 'string' ? [] : [store.head]);
    if (response === 'throw-after') {
      assert.equal(await finish(), true);
      assert.equal(store.calls.length, 1);
      assert.equal((await readReviewSession(files)).session, null);
    }
  }
});

const oldFile = { ...deletion, path: 'files/old.txt' };
const expiring = { ...initial, uploads: [upload], attachmentDeletions: [oldFile],
  snapshot: { ...initial.snapshot, undo: {
    collection: withInbox(initial, linkedRow + 'Old file:files/old.txt\n').collection, message: 'File deleted',
  } } };
const deletionOnly = { ...expiring, snapshot: withInbox(expiring, linkedRow) };
const uploadOnly = { ...expiring, attachmentDeletions: undefined };

test('Undo expiry releases deletions and removes unused uploads in one write', async () => {
  const store = windowStore(expiring);
  const discarded = [];
  const discard = async (id) => discarded.push([id, store.head, store.received.at(-1)]);
  await settleAttachmentJobs(store, expiring, expiring.snapshot.undo, undefined, store.onJournal, assert.fail, discard);
  assert.equal(store.calls.length, 0);
  await settleAttachmentJobs(store, expiring, null, undefined, store.onJournal, assert.fail, discard);
  assert.deepEqual(store.head.uploads, [], 'Unused upload stayed queued');
  assert.equal(store.calls.length, 1);
  assert.equal(store.head.snapshot.undo, null);
  assert.deepEqual(store.head.attachmentDeletions, [{ ...oldFile, ready: true }]);
  assert.deepEqual(discarded, [[upload.id, store.head, store.head]]);
});

test('deletion expiry leaves a protected job alone, then releases it and closes Undo in one write', async () => {
  const store = windowStore(deletionOnly);
  await settleAttachmentJobs(store, deletionOnly, deletionOnly.snapshot.undo, undefined, store.onJournal, assert.fail);
  assert.equal(store.calls.length, 0);
  await settleAttachmentJobs(store, deletionOnly, null, undefined, store.onJournal, assert.fail);
  assert.equal(store.calls.length, 1);
  assert.equal(store.head.snapshot.undo, null);
  assert.deepEqual(store.head.attachmentDeletions, [{ ...oldFile, ready: true }]);
  assert.deepEqual(store.head.uploads, [upload]);
  assert.deepEqual(store.received, [store.head]);
});

test('a deletion outside visible Undo becomes ready without closing Undo or pruning uploads', async () => {
  const otherDeletion = { ...deletion, path: 'files/other.txt' };
  const journal = { ...expiring, attachmentDeletions: [oldFile, otherDeletion], uploads: [upload, unused] };
  const store = windowStore(journal);
  await settleAttachmentJobs(store, journal, journal.snapshot.undo, undefined, store.onJournal, assert.fail, assert.fail);
  assert.equal(store.calls.length, 1);
  assert.equal(store.head.snapshot.undo, journal.snapshot.undo);
  assert.deepEqual(store.head.attachmentDeletions, [oldFile, { ...otherDeletion, ready: true }]);
  assert.deepEqual(store.head.uploads, journal.uploads);
});

test('upload expiry closes Undo, receives the head and then discards an unused upload', async () => {
  const store = windowStore(uploadOnly);
  const ids = [];
  const discard = async (id) => {
    ids.push([id, store.received.at(-1)]);
    throw new Error('Cleanup failed');
  };
  await settleAttachmentJobs(store, uploadOnly, uploadOnly.snapshot.undo, undefined, store.onJournal, assert.fail, discard);
  assert.equal(store.calls.length, 0);
  await settleAttachmentJobs(store, uploadOnly, null, undefined, store.onJournal, assert.fail, discard);
  assert.equal(store.calls.length, 1);
  assert.equal(store.head.snapshot.undo, null);
  assert.deepEqual(store.head.uploads, []);
  assert.equal(store.head.attachmentDeletions, undefined);
  assert.deepEqual(ids, [[upload.id, store.head]]);
});

for (const [name, journal, reportsDeletionError] of [
  ['deletion expiry', deletionOnly, true],
  ['upload expiry', uploadOnly, false],
  ['combined expiry', expiring, true],
]) {
  test(name + ' adopts a conflicting head and reports a thrown write only for deletions', async () => {
    let deletionErrors = 0;
    const discarded = [];
    const run = (store) => settleAttachmentJobs(store, journal, null, undefined, store.onJournal,
      () => deletionErrors++, async (id) => discarded.push(id));
    const conflict = windowStore(journal, refresh);
    await run(conflict);
    assert.equal(conflict.calls.length, 1);
    assert.deepEqual(conflict.received, [conflict.head]);
    assert.equal(deletionErrors, 0);
    for (const response of ['throw-before', 'throw-after']) {
      const store = windowStore(journal, response);
      deletionErrors = 0;
      await run(store);
      assert.equal(store.calls.length, 1);
      assert.deepEqual(store.received, []);
      assert.equal(deletionErrors, reportsDeletionError ? 1 : 0);
    }
    assert.deepEqual(discarded, []);
  });
}
