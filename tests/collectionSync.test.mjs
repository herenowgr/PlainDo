// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cancelCollectionTransfer, classifyCollectionSyncFailure, dismissNotices, restoreList, runCollectionSync, stageAndSyncConflict,
} from '../src/application/collectionSync.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { isCalendarWritePaused } from '../src/platform/calendarCacheStore.ts';
import { advanceJournal, journalChange } from '../src/repository/localJournal.ts';
import { CalDavError } from '../src/sync/caldav/discovery.ts';
import { DavError } from '../src/sync/webdav/client.ts';
import { reviewConflict } from '../src/sync/webdav/resolution.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { CollectionListReadError } from '../src/sync/webdav/pull.ts';
import { syncCollection, WriteVerificationError } from '../src/sync/webdav/sync.ts';

const account = { endpoint: 'https://test.invalid/gtd/', username: 'test' };
const unauthorized = new DavError('Unauthorized', 401);
const event = { url: 'https://test.invalid/calendar/event.ics', calendar: 'https://test.invalid/calendar/', data: '' };
const transfer = { id: 'event', account, event, title: 'Call', record: { file: 'inbox.txt', raw: 'Call' },
  direction: 'to-list', addition: 1, sourceTag: '"1"' };

function recordingSync(folder = false) {
  const calls = [];
  const failures = {};
  const head = { revision: 1, webdav: { account } };
  const journal = { webdav: { account }, uploads: [{}], attachmentDeletions: [{}], checklistChecks: [{}] };
  const store = { read: async () => { calls.push('read'); return head; } };
  const transport = () => { throw new Error('Unexpected request'); };
  const telegram = Promise.withResolvers();
  const checklist = Promise.withResolvers();
  const scope = {
    journal, store, folder, isDesktop: folder,
    attachments: { async list(path) {
      assert.equal(path, '');
      calls.push('folder listing');
      if (failures.listing) throw failures.listing;
      return { entries: [{ path: 'copy.txt', directory: false }, { path: 'files', directory: true }] };
    } },
    transportFor: async () => { calls.push('transport'); await store.read(); if (failures.transport) throw failures.transport; return transport; },
    calendarSide: () => ({ account: { revision: 'calendar-revision' } }),
    startTelegram: () => { calls.push('Telegram'); return telegram.promise; },
    message: (error) => error.message,
    receive: (next) => calls.push(next),
    listRefreshed: () => calls.push('last refresh'),
    setChecklistProblem: (problem) => calls.push(['checklist message', problem]),
    setFilesProblem: (problem) => calls.push(['file message', problem]),
    setTransferFailures: (items) => calls.push(['transfer messages', [...items]]),
    setViewsProblem: (problem) => calls.push(['view message', problem]),
    setContextsProblem: (problem) => calls.push(['context message', problem]),
  };
  function job(name, effect = () => {}) {
    return async (actualStore, ...args) => {
      assert.equal(actualStore, store);
      calls.push(name);
      if (failures[name]) throw failures[name];
      return effect(...args);
    };
  }
  const jobs = {
    checkCollectionPresent: job('collection present', (actual) => assert.equal(actual, transport)),
    syncAttachmentUploads: job('uploads', (_, receive) => receive('upload snapshot')),
    syncCollection: job('lists', async (_, receive, verify, refresh) => {
      assert.equal(await store.read(), head);
      await verify(head, []);
      receive('list snapshot');
      refresh('now');
    }),
    syncAttachmentDeletions: job('deletions', (_, __, local, receive) => {
      assert.equal(local, folder);
      receive('deletion snapshot');
      return 'Deletion warning';
    }),
    reportConflictCopies: job('folder copies', (paths) => {
      assert.deepEqual(paths, ['copy.txt']);
      return 'folder snapshot';
    }),
    syncCalendarTransfers: job('calendar transfers', (_, __, receive, report) => {
      if (failures.item) report(transfer, failures.item);
      receive('transfer snapshot');
    }),
    syncCustomViews: job('views', () => 'view snapshot'),
    syncContexts: job('contexts', () => 'context snapshot'),
    syncChecklistChecks: job('checklist', async (actualAccount, _, receive) => {
      assert.equal(actualAccount, account);
      await checklist.promise;
      receive('checklist snapshot');
    }),
  };
  return { calls, failures, scope, jobs, telegram, checklist };
}

for (const folder of [false, true]) {
  test(`sync publishes each stage in order for ${folder ? 'a Windows folder' : 'WebDAV'}`, async () => {
    const { calls, scope, jobs, telegram, checklist } = recordingSync(folder);
    const run = runCollectionSync(scope, jobs);
    scope.journal.uploads = [];
    scope.journal.attachmentDeletions = [];
    scope.journal.webdav.account = { ...account, username: 'changed' };
    await run;
    assert.deepEqual(calls, [
      'Telegram', ...(folder ? [] : ['checklist']), 'transport', 'read',
      'collection present', 'uploads', 'upload snapshot', ['file message', ''],
      'lists', 'read', 'list snapshot', 'last refresh', 'deletions', 'deletion snapshot', ['file message', 'Deletion warning'],
      ...(folder ? ['folder listing', 'folder copies', 'folder snapshot'] : []),
      'calendar transfers', 'transfer snapshot', ['transfer messages', []],
      'views', 'view snapshot', ['view message', ''], 'contexts', 'context snapshot', ['context message', ''],
    ]);
    telegram.resolve();
    checklist.resolve();
    await new Promise(setImmediate);
    if (!folder) assert.deepEqual(calls.slice(-2), ['checklist snapshot', ['checklist message', '']]);
  });
}

test('failed uploads report a warning and still sync lists and deletions', async () => {
  const { calls, failures, scope, jobs } = recordingSync(true);
  failures.uploads = new Error('Upload failed');
  await runCollectionSync(scope, jobs);
  assert.deepEqual(calls.slice(4, 8), ['uploads', ['file message', 'Upload failed'], 'lists', 'read']);
  assert.ok(calls.includes('deletions'));
});

test('verification failure skips deletion and only aborts for a DAV 401 cause', async () => {
  for (const cause of [new Error('Calendar unavailable'), unauthorized]) {
    const { calls, failures, scope, jobs } = recordingSync(true);
    failures.lists = new WriteVerificationError(cause);
    const run = runCollectionSync(scope, jobs);
    if (cause === unauthorized) {
      await assert.rejects(run, (error) => error === unauthorized);
      assert.equal(calls.at(-1), 'lists');
    } else {
      await run;
      assert.deepEqual(calls.slice(calls.indexOf('lists') + 1, calls.indexOf('lists') + 5), ['folder listing', 'folder copies', 'folder snapshot', 'calendar transfers']);
      assert.ok(calls.includes('contexts'));
    }
    assert.ok(!calls.includes('deletions'));
  }
});

for (const stage of ['transport', 'collection present', 'uploads', 'lists', 'deletions', 'listing', 'folder copies',
  'calendar transfers', 'views', 'contexts', 'checklist']) {
  test(`a DAV 401 from ${stage} follows its own stopping rule`, async () => {
    const { calls, failures, scope, jobs } = recordingSync(stage !== 'checklist');
    failures[stage] = unauthorized;
    const run = runCollectionSync(scope, jobs);
    if (['collection present', 'uploads', 'deletions', 'listing', 'checklist'].includes(stage)) {
      await run;
      assert.ok(calls.includes('contexts'));
      if (stage === 'collection present') assert.ok(!calls.includes('uploads'));
      if (stage === 'listing') assert.ok(!calls.includes('folder copies'));
      if (stage === 'checklist') assert.ok(calls.some((entry) => entry[0] === 'checklist message' && entry[1] === 'Unauthorized'));
      if (['collection present', 'uploads', 'deletions'].includes(stage)) {
        assert.ok(calls.some((entry) => entry[0] === 'file message' && entry[1] === 'Unauthorized'));
      }
    } else {
      await assert.rejects(run, (error) => error === unauthorized);
      assert.equal(calls.at(-1), stage === 'transport' ? 'read' : stage);
    }
  });
}

test('classifies unreadable lists independently of authentication and folder access', () => {
  const classify = classifyCollectionSyncFailure;
  const forbidden = new DavError('Forbidden', 403);
  const fields = (needsCredentials, folderUnavailable = false, unreadableList = undefined) =>
    ({ unreadableList, folderUnavailable, needsCredentials });
  assert.deepEqual(classify(unauthorized, false, false), fields(true));
  assert.deepEqual(classify(new CollectionListReadError('todo.txt', unauthorized), false, false), fields(true, false, 'todo.txt'));
  assert.deepEqual(classify(new CollectionListReadError('todo.txt', forbidden), true, true), fields(false, true, 'todo.txt'));
  assert.deepEqual(classify(forbidden, true, true), fields(false, true));
  assert.deepEqual(classify(forbidden, true, false), fields(true, true));
  assert.deepEqual(classify(forbidden, false, false), fields(false));
  assert.deepEqual(classify(new Error('Other'), true, false), fields(false));
});

test('offline transfer failures stay silent and calendar authentication keeps its own reconnect notice', async () => {
  for (const error of [new Error('Network error'), unauthorized, new CalDavError('Calendar expired', 401)]) {
    const { calls, failures, scope, jobs } = recordingSync(true);
    failures.item = error;
    await runCollectionSync(scope, jobs);
    assert.deepEqual(calls.find(([label]) => label === 'transfer messages'), ['transfer messages',
      error instanceof CalDavError ? [[transfer.id, { message: error.message, reconnect: true, revision: 'calendar-revision' }]] : [],
    ]);
  }
});

async function savedCollection(todo = '') {
  let head = null;
  let version = 1;
  const files = Object.fromEntries(collectionFiles.map((file) => [file, { text: file === 'todo.txt' ? todo : '', etag: '"1"' }]));
  const store = {
    read: async () => head,
    async compareAndWrite(revision, next) {
      if ((head?.revision ?? null) !== revision) return { saved: false, current: head };
      head = next;
      return { saved: true, current: head };
    },
  };
  const server = {
    read: () => {},
    change(file, text) { files[file] = { text, etag: `"${++version}"` }; },
    async transport({ method, file, etag, body, create }) {
      if (method === 'PROPFIND') return { status: 207, collection: true };
      const current = files[file];
      if (method === 'GET') {
        await server.read(file);
        return !current ? { status: 404 } : etag === current.etag ? { status: 304 } : { status: 200, ...current };
      }
      assert.equal(method, 'PUT');
      if (create ? current : etag !== current?.etag) return { status: 412 };
      server.change(file, body);
      return { status: 204 };
    },
  };
  await openDavJournal(store, account, files);
  async function edit(file, text) {
    const current = await store.read();
    const next = journalChange(current, { ...current.snapshot, collection: { ...current.snapshot.collection, [file]: text } }, 'edit');
    assert.equal((await store.compareAndWrite(current.revision, next)).saved, true);
    return next;
  }
  return { store, server, files, edit };
}

test('an edit saved during a background list read survives and is still pending', async () => {
  const { store, server, files, edit } = await savedCollection();
  const { scope } = recordingSync();
  const reading = Promise.withResolvers();
  const resume = Promise.withResolvers();
  server.read = async (file) => {
    if (file !== 'inbox.txt') return;
    reading.resolve();
    await resume.promise;
  };
  const received = [];
  const run = runCollectionSync({ ...scope, journal: await store.read(), store, attachments: undefined,
    transportFor: async () => server.transport, receive: (next) => received.push(next) });
  await Promise.race([reading.promise, run.then(() => assert.fail('Sync finished without reading Inbox'))]);
  const edited = await edit('inbox.txt', 'Save local edit id:local\n');
  resume.resolve();
  await run;
  const next = await store.read();
  assert.equal(next.snapshot.collection['inbox.txt'], edited.snapshot.collection['inbox.txt']);
  assert.deepEqual(next.pending, edited.pending);
  assert.equal(files['inbox.txt'].text, '');
  assert.deepEqual(received.at(-1).pending, edited.pending);
});

test('notice dismissal and list restoration publish the current head even on a lost write', async () => {
  const { store } = await savedCollection();
  const head = await store.read();
  const current = advanceJournal(head, { webdav: { ...head.webdav, notices: ['Deleted (todo.txt)'],
    deletedLists: [{ file: 'todo.txt', text: 'Recovered id:one\n' }, { file: 'inbox.txt', text: 'Keep', creating: true }] } });
  await store.compareAndWrite(head.revision, current);
  const received = [];
  const receive = (next) => received.push(next);
  const competing = advanceJournal(current, {});
  const staleStore = { ...store, compareAndWrite: async () => ({ saved: false, current: competing }) };
  await dismissNotices(staleStore, receive);
  await assert.rejects(restoreList(staleStore, receive, 'todo.txt'), /collection changed/i);
  assert.deepEqual(received, [competing, competing]);
  await restoreList(store, receive, 'todo.txt');
  const restored = await store.read();
  assert.equal(restored.snapshot.collection['todo.txt'], 'Recovered id:one\n');
  assert.equal(restored.pending.length, 1);
  assert.equal(received.at(-1), restored);
  const withNotice = advanceJournal(restored, { webdav: { ...restored.webdav, notices: ['A notice'] } });
  await store.compareAndWrite(restored.revision, withNotice);
  await dismissNotices(store, receive);
  assert.deepEqual(received.at(-1).webdav.deletedLists, [current.webdav.deletedLists[1]]);
  assert.equal(received.at(-1).webdav.notices, undefined);
});

test('cancellation rereads while paused, publishes a competing head and refreshes only on success', async () => {
  const { store } = await savedCollection();
  const head = await store.read();
  const current = advanceJournal(head, { calendarTransfers: [transfer] });
  await store.compareAndWrite(head.revision, current);
  const calls = [];
  const scope = { store, receive: (next) => calls.push(next),
    calendarSide: () => ({ refresh: () => { assert.equal(isCalendarWritePaused(account, event.url), false); calls.push('refresh'); } }) };
  const callbacks = {
    cancelled: () => calls.push('cancelled'),
    failed: (error) => calls.push(error.message),
    finished: () => calls.push('finished'),
  };
  const guarded = { ...transfer, direction: 'to-calendar', removal: 1 };
  const raced = { ...scope, store: { ...store, read: async () => isCalendarWritePaused(account, event.url)
    ? { ...current, calendarTransfers: [guarded] } : current } };
  await cancelCollectionTransfer(raced, transfer.id, callbacks);
  assert.deepEqual(calls.splice(0), ['The transfer changed. Sync and try again.', 'finished']);
  const stale = { ...scope, store: { ...store, compareAndWrite: async () => ({ saved: false, current }) } };
  await cancelCollectionTransfer(stale, transfer.id, callbacks);
  assert.deepEqual(calls.splice(0), [current, 'The collection changed. Try again.', 'finished']);
  await cancelCollectionTransfer(scope, transfer.id, callbacks);
  const next = await store.read();
  assert.deepEqual(next.calendarTransfers, []);
  assert.deepEqual(calls, [next, 'refresh', 'cancelled', 'finished']);
});

test('conflict staging rejects a stale review and publishes a saved resolution before replay', async () => {
  const { store, server, files, edit } = await savedCollection('Original id:a\n');
  await edit('todo.txt', 'Local id:a\n');
  server.change('todo.txt', 'Remote id:a\n');
  const conflicted = await syncCollection(store, server.transport);
  const review = await reviewConflict(conflicted, server.transport);
  const calls = [];
  const scope = { store, transportFor: async () => server.transport, folder: false, calendarSide: () => undefined,
    receive: () => calls.push('receive'), listRefreshed: () => calls.push('refresh') };
  const stage = () => stageAndSyncConflict(scope, review, { kind: 'device' }, new Map(), {
    staged: (next) => {
      assert.ok(next.webdav.resolution);
      assert.equal(files['todo.txt'].text, 'Remote id:a\n');
      calls.push('staged');
    },
    reportFailures: (failures) => { assert.equal(failures.size, 0); calls.push('failures'); },
    failed: (error, staged) => calls.push([error.message, staged]),
    finished: () => calls.push('finished'),
  });
  const compareAndWrite = store.compareAndWrite;
  store.compareAndWrite = async () => ({ saved: false, current: conflicted });
  await stage();
  assert.deepEqual(calls.splice(0), [['The saved versions changed. Open the conflict again.', false], 'finished']);
  store.compareAndWrite = compareAndWrite;
  await stage();
  assert.equal(calls[0], 'staged');
  assert.deepEqual(calls.slice(-3), ['refresh', 'failures', 'finished']);
  assert.equal(files['todo.txt'].text, 'Local id:a\n');
  assert.equal((await store.read()).pending.length, 0);
});
