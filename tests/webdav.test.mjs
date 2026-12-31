// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureInInbox } from '../src/application/inboxFlow.ts';
import { moveInboxAction } from './inboxMove.mjs';
import { addContext, changeContext, contextCatalog, removeReusableContext, reusableContextNames } from '../src/application/contextCatalog.ts';
import { readContextIcon, withContextIcon } from '../src/application/contextIcons.ts';
import { saveRecord } from '../src/application/recordEditor.ts';
import { beginMoveToList } from '../src/application/calendarTransfers.ts';
import { calendarSearchEntries, emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../src/core/models/document.ts';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import { closeRecord } from '../src/application/recordLifecycle.ts';
import { summarizeTextChanges } from '../src/features/webdav/conflictChanges.ts';
import { advanceJournal, decodeJournal, journalChange } from '../src/repository/localJournal.ts';
import { syncCalendarTransfers, verifyCalendarDestinations } from '../src/sync/calendarTransfers.ts';
import { fetchFile, initializeCollection, inspectCollection } from '../src/sync/webdav/client.ts';
import { syncContexts } from '../src/sync/webdav/contexts.ts';
import { checkCollection } from '../src/sync/webdav/importCheck.ts';
import { mergeText } from '../src/sync/webdav/merge.ts';
import { preserveEditorEndings, resolutionTarget, reviewConflict, saveConflictResolution } from '../src/sync/webdav/resolution.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { CollectionListReadError } from '../src/sync/webdav/pull.ts';
import { syncCollection } from '../src/sync/webdav/sync.ts';
import { restoreDeletedList } from '../src/application/deletedLists.ts';
import { fitsTextLimit } from '../src/sync/webdav/types.ts';

const account = { endpoint: 'https://test.invalid/gtd/', username: 'test' };
const day = '2026-12-11';

function setup(seed = {}, missing = []) {
  let version = 0;
  let head = null;
  const files = {};
  const writes = [];
  function write(file, text) { files[file] = { text, etag: '"' + ++version + '"' }; }
  for (const file of collectionFiles) if (!missing.includes(file)) write(file, seed[file] ?? '');
  const store = {
    read: async () => decodeJournal(JSON.parse(head)),
    async compareAndWrite(expected, next) {
      const current = decodeJournal(JSON.parse(head));
      if ((current?.revision ?? null) !== expected) return { saved: false, current };
      head = JSON.stringify(next);
      return { saved: true, current: decodeJournal(JSON.parse(head)) };
    },
  };
  const server = {
    files, writes, write,
    intercept: () => {},
    async transport(request) {
      await server.intercept(request);
      const { method, file, etag, body, create } = request;
      const old = files[file];
      if (method === 'PROPFIND') return { status: 207, collection: true };
      if (method === 'GET') return !old ? { status: 404 }
        : etag === old.etag ? { status: 304 } : { status: 200, ...old };
      if (create ? old : etag !== old?.etag || !etag) return { status: 412 };
      writes.push(file);
      write(file, body);
      return { status: 204 };
    },
  };
  return { store, server, sync: () => syncCollection(store, server.transport), open: () => openDavJournal(store, account, files) };
}

async function save(store, mutate, kind = 'edit') {
  const current = await store.read();
  const next = journalChange(current, mutate(current.snapshot), kind);
  assert.equal((await store.compareAndWrite(current.revision, next)).saved, true);
  return next;
}

function move(snapshot, threshold = '') {
  const source = readRecords(snapshot.collection).find(({ file }) => file === 'inbox.txt');
  const collection = moveInboxAction(snapshot.collection, source, {
    description: source.record.description, threshold, removeIncompatible: false,
  });
  return { collection, undo: { collection: snapshot.collection, message: 'Moved' } };
}

for (const folder of [true, false]) {
  for (const kind of ['server', 'edit']) {
    test(`rechecks the retained list before accepting a move resolution (${kind}, folder ${folder})`, async () => {
      const { store, open, server, sync } = setup({ 'inbox.txt': day + ' Milk id:t1' });
      server.transport.localFolder = folder;
      await open();
      const next = await save(store, move);
      server.intercept = ({ method, file }) => {
        if (method === 'PUT' && file === 'inbox.txt') server.write(file, day + ' Milk updated id:t1');
      };
      const review = await reviewConflict(await sync(), server.transport);
      const staged = await saveConflictResolution(store, server.transport, review, kind === 'server' ? { kind }
        : { kind, contents: { 'inbox.txt': '', 'todo.txt': next.snapshot.collection['todo.txt'] } });
      const kept = kind === 'server' ? 'inbox.txt' : 'todo.txt';
      const contents = Object.fromEntries(staged.webdav.resolution.writes.map(({ file, target }) => [file, target]));
      server.intercept = ({ method, file }) => {
        if (method === 'PUT' && file !== kept) server.write(kept, '');
      };
      await sync();
      server.intercept = () => {};
      const reloaded = await store.read();
      assert.equal(reloaded.pending.length, 1);
      assert.equal(reloaded.webdav.conflict.file, kept);
      assert.deepEqual(reloaded.webdav.resolution, staged.webdav.resolution);
      const retry = await reviewConflict(await sync(), server.transport);
      assert.equal(retry.versions.find(({ file }) => file === kept).local, contents[kept]);
      await saveConflictResolution(store, server.transport, retry, { kind: 'edit', contents });
      const recovered = await sync();
      assert.equal(recovered.pending.length, 0);
      assert.equal(recovered.webdav.conflict, undefined);
      assert.match(contents[kept], /Milk.*id:t1/u);
      assert.equal(server.files[kept].text, contents[kept]);
      assert.equal(recovered.snapshot.collection[kept], contents[kept]);
    });
  }
  test(`partial recovery warns only about still missing IDs after reload (folder ${folder})`, async () => {
    const { store, open, server, sync } = setup({
      'todo.txt': 'A id:t1\nB id:t2\nC id:t3\n',
      'waitingfor.txt': 'Depends on A after:t1\nDepends on B after:t2\nDepends on C after:t3\n',
    });
    server.transport.localFolder = folder;
    await open();
    delete server.files['todo.txt'];
    server.write('reference.txt', 'Moved C id:t3\n');
    server.intercept = ({ file, create }) => {
      if (file === 'todo.txt' && create) server.write(file, 'Edited A id:t1\n');
    };
    await sync();
    const journal = await store.read();
    assert.match(journal.webdav.notices[0], /Depends on B/u);
    assert.doesNotMatch(journal.webdav.notices[0], /Depends on [AC]/u);
    const restored = restoreDeletedList(journal, 'todo.txt');
    assert.equal(restored.snapshot.collection['todo.txt'], 'B id:t2\nEdited A id:t1\n');
  });
  test(`restore counts identical lines across lists and saved copies after reload (folder ${folder})`, async () => {
    const { store, open, server, sync } = setup({ 'todo.txt': 'Repeat\nRepeat\n' });
    server.transport.localFolder = folder;
    await open();
    delete server.files['todo.txt'];
    server.intercept = ({ file, create }) => {
      if (file === 'todo.txt' && create) server.write(file, 'Repeat\n');
    };
    await sync();
    const journal = await store.read();
    journal.webdav.deletedLists.push({ ...journal.webdav.deletedLists[0] });
    const restored = restoreDeletedList(journal, 'todo.txt');
    assert.equal(restored.snapshot.collection['todo.txt'], 'Repeat\nRepeat\n');
    assert.equal(restored.webdav.deletedLists, undefined);
    server.write('reference.txt', 'Repeat\n');
    await sync();
    const moved = restoreDeletedList(await store.read(), 'todo.txt');
    assert.equal(moved.snapshot.collection['todo.txt'], 'Repeat\n');
    assert.equal(moved.snapshot.collection['reference.txt'], 'Repeat\n');
  });
  for (const resumed of [true, false]) {
    test(`rechecks a move into a populated destination (folder ${folder}, resumed ${resumed})`, async () => {
      const { store, open, server, sync } = setup({ 'inbox.txt': resumed ? 'Buy milk' : 'Buy milk id:milk' });
      if (folder) server.transport.localFolder = true;
      await open();
      const next = await save(store, (snapshot) => move(snapshot));
      const target = next.snapshot.collection['todo.txt'];
      if (resumed) {
        server.intercept = ({ method, file }) => {
          if (method === 'PUT' && file === 'inbox.txt') throw new Error('interrupted');
        };
        await assert.rejects(sync, /interrupted/u);
      }
      server.write('todo.txt', target + (resumed ? '\nIndependent' : ''));
      server.intercept = ({ method, file }) => {
        if (method === 'PUT' && file === 'inbox.txt') server.write('todo.txt', resumed ? 'Independent' : '');
      };
      await sync();
      const result = await store.read();
      assert.equal(result.pending.length, 1);
      assert.ok(result.webdav.conflict);
      assert.match(result.snapshot.collection['todo.txt'], /Buy milk/u);
    });
  }
  for (const returned of ['', 'Keep A\n', 'Keep A\nKeep B\n']) {
    test(`recovery survives a competing list creation (folder ${folder}, length ${returned.length})`, async () => {
      const original = 'Keep A\nKeep B\n';
      const { store, open, server, sync } = setup({ 'todo.txt': original });
      if (folder) server.transport.localFolder = true;
      await open();
      delete server.files['todo.txt'];
      server.intercept = ({ file, create }) => {
        if (file === 'todo.txt' && create) server.write(file, returned);
      };
      await sync();
      server.write('reference.txt', 'Keep A\n');
      await sync();
      const result = await store.read();
      if (returned === original) return assert.equal(result.webdav.deletedLists, undefined);
      assert.deepEqual(result.webdav.deletedLists, [{ file: 'todo.txt', text: original }]);
      assert.match(result.webdav.notices[0], /missing items/u);
      const restored = restoreDeletedList(result, 'todo.txt');
      assert.equal(restored.snapshot.collection['todo.txt'], 'Keep B\n' + returned);
    });
  }
}

test('list uploads respect the 10 MiB UTF-8 read limit before writing', async () => {
  const limit = 10 * 1024 * 1024;
  const atLimit = 'α'.repeat(limit / 2);
  assert.equal(fitsTextLimit(atLimit), true);
  assert.equal(fitsTextLimit(atLimit + 'x'), false);
  const { open, server, sync, store } = setup();
  await open();
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'inbox.txt': atLimit + 'x' } }));
  await assert.rejects(sync, /10 MB/u);
  assert.deepEqual(server.writes, []);
  assert.equal((await store.read()).pending.length, 1);
  assert.equal((await store.read()).webdav.plan, undefined);
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'inbox.txt': '' } }), 'undo');
  assert.equal((await store.read()).pending.length, 0);
});

test('refresh reads unchanged lists in bounded batches without changing their remote versions', async () => {
  const { open, server, sync } = setup();
  await open();
  let running = 0;
  let peak = 0;
  const batches = [];
  server.intercept = async (request) => {
    if (!request.parallelRead) return;
    assert.equal(request.method, 'GET');
    assert.equal(request.etag, server.files[request.file].etag);
    batches.push(request.file);
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
  };
  await sync();
  assert.equal(peak, 3);
  assert.deepEqual(batches, collectionFiles);
  assert.deepEqual(server.writes, []);
});

test('reads both lists together before writing a pending move', async () => {
  const { open, server, store, sync } = setup({ 'inbox.txt': 'Book tickets id:trip\n' });
  await open();
  await save(store, move);
  const pendingReads = new Set();
  let peak = 0;
  server.intercept = async ({ method, file, etag }) => {
    if (method !== 'GET' || etag || server.writes.length || !['inbox.txt', 'todo.txt'].includes(file)) return;
    pendingReads.add(file);
    peak = Math.max(peak, pendingReads.size);
    await new Promise((resolve) => setImmediate(resolve));
    pendingReads.delete(file);
  };
  await sync();
  assert.equal(peak, 2);
  assert.deepEqual(server.writes, ['todo.txt', 'inbox.txt']);
  assert.equal(server.files['inbox.txt'].text, '');
  assert.match(server.files['todo.txt'].text, /Book tickets id:trip/);
});

test('reads the lists in bounded batches when a move must be replanned', async () => {
  const original = 'Book tickets id:trip\n';
  const addedElsewhere = 'Call the venue id:venue\n';
  const { open, server, store, sync } = setup({ 'inbox.txt': original });
  await open();
  await save(store, move);
  let raced = false;
  let running = 0;
  let peak = 0;
  server.intercept = async ({ method, file, etag }) => {
    if (!raced && method === 'PUT' && file === 'inbox.txt') {
      raced = true;
      server.write(file, original + addedElsewhere);
    }
    if (!raced || method !== 'GET' || etag) return;
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
  };
  const synced = await sync();
  assert.equal(peak, 3);
  assert.deepEqual(synced.pending, []);
  assert.deepEqual(server.writes, ['todo.txt', 'inbox.txt']);
  assert.equal(server.files['inbox.txt'].text, addedElsewhere);
  assert.equal(server.files['todo.txt'].text, original.trimEnd());
});

test('requires confirmation before creating missing files and preserves files made concurrently', async () => {
  const { server } = setup({ 'inbox.txt': '\uFEFFfirst\r\n' }, ['done.txt', 'todo.txt']);
  const inspection = await inspectCollection(server.transport);
  await assert.rejects(() => initializeCollection(server.transport, inspection, false), /Confirm/);
  assert.deepEqual(server.writes, []);
  server.write('todo.txt', 'Existing outside the app');
  const ready = await initializeCollection(server.transport, inspection, true);
  assert.deepEqual(server.writes, ['done.txt']);
  assert.equal(ready['todo.txt'].text, 'Existing outside the app');
  assert.equal(ready['inbox.txt'].text, '\uFEFFfirst\r\n');
});

test('distinguishes an empty file from an unreadable or unverifiable WebDAV response', async () => {
  const load = (response) => fetchFile(async () => response, 'inbox.txt');
  assert.deepEqual(await load({ status: 200, text: '', etag: '"empty"' }), { text: '', etag: '"empty"' });
  assert.equal(await load({ status: 404 }), null);
  await assert.rejects(() => load({ status: 204 }), /HTTP 204/);
  await assert.rejects(() => load({ status: 200, etag: '"valid"' }), /valid text/);
  await assert.rejects(() => load({ status: 200, text: '' }), /no ETag/);
  await assert.rejects(() => load({ status: 200, text: '', etag: 'W/"empty"' }), /weak ETag/);
  await assert.rejects(() => load({ status: 200, text: '', etag: 'empty' }), /invalid ETag/);
});

test('a create response with a strong ETag skips the GET, while a weak ETag requires verification', async () => {
  const { server } = setup({}, ['done.txt', 'todo.txt']);
  const inspection = await inspectCollection(server.transport);
  const reads = [];
  const ready = await initializeCollection(async (request) => {
    const result = await server.transport(request);
    if (request.method === 'GET') reads.push(request.file);
    if (request.method === 'PUT') {
      const { etag } = server.files[request.file];
      return { status: 201, etag: request.file === 'done.txt' ? etag : `W/${etag}` };
    }
    return result;
  }, inspection, true);
  assert.deepEqual(reads, ['todo.txt']);
  assert.deepEqual(ready, server.files);
});

test('remembers unused contexts and merges another device’s context file after a concurrent create', async () => {
  const { store, server, open } = setup();
  await open();
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'todo.txt': 'Call @phone @lowenergy' } }));
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'todo.txt': 'Call' } }));
  assert.deepEqual((await store.read()).contexts.pending, ['phone']);
  await assert.rejects(() => syncContexts(store, async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual((await store.read()).contexts.pending, ['phone']);

  const file = 'contexts.txt';
  let raced = false;
  const transport = async (request) => {
    if (request.etag !== '"plaindo-outdated-version"') assert.equal(request.file, file);
    if (request.method === 'PUT' && request.create && !raced) {
      raced = true;
      server.write(file, '@γραφείο\r\n');
    }
    return server.transport(request);
  };
  await syncContexts(store, transport);
  // BF-08: the file keeps its own CRLF line endings.
  assert.equal(server.files[file].text, '@γραφείο\r\n@phone\r\n');
  assert.deepEqual((await store.read()).contexts, { saved: ['γραφείο', 'phone'], pending: [] });

  const second = setup();
  await second.open();
  const synced = await syncContexts(second.store, server.transport);
  assert.deepEqual(synced.contexts.saved, ['γραφείο', 'phone']);
  // BF-08: lines that are not saved contexts (energy tags, notes) are ignored and kept.
  server.write(file, 'invalid context with spaces\n@lowenergy\n\n@phone\n');
  const tolerant = await syncContexts(store, transport);
  assert.deepEqual(tolerant.contexts.saved, ['phone']);
  assert.equal(server.files[file].text, 'invalid context with spaces\n@lowenergy\n\n@phone\n');
});

test('keeps the existing byte-order marks when deleting the first saved context', async () => {
  const { store, server, open } = setup();
  const file = 'contexts.txt';
  server.write(file, '\uFEFF\uFEFF@phone\r\n@office\r\n');
  await open();
  const before = await syncContexts(store, server.transport);
  await store.compareAndWrite(before.revision, changeContext(before, 'phone', null));
  await syncContexts(store, server.transport);
  assert.equal(server.files[file].text, '\uFEFF\uFEFF@office\r\n');
});

test('renames context tags offline, retains the old catalog entry until the lists sync, and deletes only unused contexts', async () => {
  const { store, server, sync, open } = setup({
    'todo.txt': '\uFEFFCall  @phone url:https://example.invalid/@phone @Phone\r\nLeave @phone2\n',
    'done.txt': 'x 2026-12-11 Called @phone\r',
  });
  const file = 'contexts.txt';
  server.write(file, '@phone\n@zulu\n@alpha\n');
  await open();
  await syncContexts(store, server.transport);
  const before = await store.read();
  assert.deepEqual(contextCatalog(before.contexts, readRecords(before.snapshot.collection)).slice(0, 1), [{ name: 'alpha', count: 0 }]);
  assert.throws(() => changeContext(before, 'phone', null), /before deleting/);
  const renamed = changeContext(before, 'phone', 'calls');
  assert.equal(renamed.snapshot.collection['todo.txt'], '\uFEFFCall  @calls url:https://example.invalid/@phone @Phone\r\nLeave @phone2\n');
  assert.equal(renamed.snapshot.collection['done.txt'], 'x 2026-12-11 Called @calls\r');
  await store.compareAndWrite(before.revision, renamed);
  await syncContexts(store, server.transport);
  assert.match(server.files[file].text, /^@phone\n/u);
  await sync();
  assert.equal((await store.read()).pending.length, 0, JSON.stringify((await store.read()).webdav.conflict));
  assert.equal(server.files['done.txt'].text, renamed.snapshot.collection['done.txt']);
  assert.equal(server.files['todo.txt'].text, renamed.snapshot.collection['todo.txt']);
  assert.deepEqual((await store.read()).contexts.removed, ['phone']);
  const after = await store.read();
  assert.ok(!readRecords(after.snapshot.collection).some(({ record }) => record.contexts.includes('phone')), JSON.stringify(after.snapshot.collection));
  await syncContexts(store, server.transport);
  assert.match(server.files['todo.txt'].text, /@calls/u);
  assert.doesNotMatch(server.files[file].text, /^@phone$/mu);

  const current = await store.read();
  const deleted = changeContext(current, 'alpha', null);
  await store.compareAndWrite(current.revision, deleted);
  await syncContexts(store, server.transport);
  assert.doesNotMatch(server.files[file].text, /^@alpha$/mu);
  const second = setup();
  await second.open();
  await syncCollection(second.store, server.transport);
  const synced = await syncContexts(second.store, server.transport);
  assert.ok(synced.contexts.saved.includes('calls'));
  assert.ok(!synced.contexts.saved.includes('phone') && !synced.contexts.saved.includes('alpha'));
  assert.equal(synced.snapshot.collection['todo.txt'], renamed.snapshot.collection['todo.txt']);
});

test('confirmed deletion removes the context from records before the catalog sync', async () => {
  const { store, server, sync, open } = setup({
    'todo.txt': 'Call @phone url:https://example.invalid/@phone @Phone\r\nLeave @phone2\n',
    'done.txt': 'x 2026-12-11 Called @phone\r',
  });
  server.write('contexts.txt', '@phone\n@Phone\n');
  await open();
  await syncContexts(store, server.transport);
  const before = await store.read();
  assert.throws(() => changeContext(before, 'phone', null, 1), /current number/);
  const deleted = changeContext(before, 'phone', null, 2);
  await store.compareAndWrite(before.revision, deleted);
  await syncContexts(store, server.transport);
  assert.match(server.files['contexts.txt'].text, /^@phone$/mu);
  await sync();
  await syncContexts(store, server.transport);
  assert.equal(server.files['todo.txt'].text, 'Call  url:https://example.invalid/@phone @Phone\r\nLeave @phone2\n');
  assert.equal(server.files['done.txt'].text, 'x 2026-12-11 Called \r');
  assert.doesNotMatch(server.files['contexts.txt'].text, /^@phone$/mu);
});

test('a context that gains a server-side use before deletion stays in the catalog', async () => {
  const { store, server, sync, open } = setup();
  const file = 'contexts.txt';
  server.write(file, '@phone\n');
  await open();
  await syncContexts(store, server.transport);
  const current = await store.read();
  await store.compareAndWrite(current.revision, changeContext(current, 'phone', null));
  server.write('todo.txt', 'Added by another device @phone');
  await sync();
  const synced = await syncContexts(store, server.transport);
  assert.equal(server.files[file].text, '@phone\n');
  assert.deepEqual(contextCatalog(synced.contexts, readRecords(synced.snapshot.collection)), [{ name: 'phone', count: 1 }]);
});

test('catalog-only removal keeps used tags and unrelated bytes, retries conflicts and supports explicit re-add', async () => {
  const { store, server, sync, open } = setup({
    'todo.txt': 'Call @phone @Phone\r\n',
    'done.txt': 'x 2026-12-11 Called @phone\r',
  });
  const file = 'contexts.txt';
  server.write(file, '\uFEFF@phone\r\n@Phone\n\r@lowenergy\r\n\u0391 note');
  await open();
  await syncContexts(store, server.transport);
  const before = await store.read();
  const removal = removeReusableContext(before, 'phone');
  assert.deepEqual(removal.snapshot, before.snapshot);
  assert.deepEqual(removal.pending, before.pending);
  assert.deepEqual(reusableContextNames(removal.contexts), ['Phone']);
  assert.deepEqual(contextCatalog(removal.contexts, readRecords(removal.snapshot.collection))
    .find(({ name }) => name === 'phone'), { name: 'phone', count: 2 });
  await store.compareAndWrite(before.revision, removal);
  await assert.rejects(() => syncContexts(store, async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual((await store.read()).contexts.catalogRemoved, ['phone']);
  let raced = false;
  server.intercept = (request) => {
    if (request.method === 'PUT' && request.file === file && !raced) {
      raced = true;
      server.write(file, server.files[file].text + '\n@other');
    }
  };
  await syncContexts(store, server.transport);
  assert.ok(raced);
  assert.equal(server.files[file].text, '\uFEFF@Phone\n\r@lowenergy\r\n\u0391 note\n@other');
  assert.equal((await store.read()).contexts.catalogRemoved, undefined);
  assert.equal(server.files['todo.txt'].text, before.snapshot.collection['todo.txt']);
  assert.equal(server.files['done.txt'].text, before.snapshot.collection['done.txt']);

  await save(store, (snapshot) => ({
    ...snapshot,
    collection: { ...snapshot.collection, 'inbox.txt': 'Another @phone\r\n', 'todo.txt': 'Call tomorrow @phone @Phone\r\n' },
  }));
  await sync();
  const edited = await syncContexts(store, server.transport);
  assert.deepEqual(reusableContextNames(edited.contexts), ['Phone', 'other']);
  const added = addContext(edited, '@phone');
  await store.compareAndWrite(edited.revision, added);
  const synced = await syncContexts(store, server.transport);
  assert.deepEqual(reusableContextNames(synced.contexts), ['Phone', 'other', 'phone']);
  assert.equal(server.files[file].text, '\uFEFF@Phone\n\r@lowenergy\r\n\u0391 note\n@other\r\n@phone\r\n');
});

test('context icons persist by exact collection tag and follow rename without entering list or catalog text', async () => {
  const { store, server, sync, open } = setup({ 'todo.txt': 'Call @phone @Phone\n' });
  server.write('contexts.txt', '@phone\n@Phone\n');
  await open();
  const before = await syncContexts(store, server.transport);
  const icons = withContextIcon(withContextIcon(undefined, 'phone', 'folder'), 'Phone', 'book');
  const preferred = advanceJournal(before, { contextIcons: icons });
  await store.compareAndWrite(before.revision, preferred);
  assert.equal(readContextIcon((await store.read()).contextIcons, 'phone'), 'folder');
  assert.equal(readContextIcon((await store.read()).contextIcons, 'Phone'), 'book');
  assert.equal(readContextIcon((await store.read()).contextIcons, 'PHONE'), 'default');
  await syncContexts(store, server.transport);
  assert.equal(server.files['todo.txt'].text, 'Call @phone @Phone\n');
  assert.equal(server.files['contexts.txt'].text, '@phone\n@Phone\n');

  const current = await store.read();
  const renamed = changeContext(current, 'phone', 'calls');
  await store.compareAndWrite(current.revision, renamed);
  await sync();
  const synced = await syncContexts(store, server.transport);
  assert.equal(readContextIcon(synced.contextIcons, 'calls'), 'folder');
  assert.equal(readContextIcon(synced.contextIcons, 'phone'), 'default');
  assert.deepEqual(withContextIcon(synced.contextIcons, 'calls', 'default'), { Phone: 'book' });
  assert.deepEqual((await setup().open()).contextIcons, undefined);
});

test('switching connected collections restores the local icon for the same tag independently', async () => {
  const cases = [
    { a: { endpoint: 'file:///Fixture/A', username: '' }, b: { endpoint: 'file:///Fixture/B', username: '' } },
    { a: account, b: { ...account, username: 'other-test-user' } },
  ];
  for (const { a, b } of cases) {
    const { store, server } = setup({ 'todo.txt': 'Call @phone\n' });
    server.write('contexts.txt', '@phone\n');
    const switchTo = (destination) => openDavJournal(store, destination, server.files, true);
    async function setIcon(current, icon) {
      const next = advanceJournal(current, { contextIcons: withContextIcon(current.contextIcons, 'phone', icon) });
      assert.equal((await store.compareAndWrite(current.revision, next)).saved, true);
    }

    // The preexisting active-only journal must retain its preference on the first switch.
    const first = await openDavJournal(store, a, server.files);
    await setIcon(first, 'folder');
    assert.equal((await store.read()).inactiveContextIcons, undefined);
    const second = await switchTo(b);
    assert.equal(readContextIcon(second.contextIcons, 'phone'), 'default');
    await setIcon(second, 'book');
    const restoredA = await switchTo(a);
    assert.equal(readContextIcon(restoredA.contextIcons, 'phone'), 'folder');
    await setIcon(restoredA, 'default');
    const restoredB = await switchTo(b);
    assert.equal(readContextIcon(restoredB.contextIcons, 'phone'), 'book');
    assert.equal(readContextIcon((await switchTo(a)).contextIcons, 'phone'), 'default');
    assert.equal(readContextIcon((await switchTo(b)).contextIcons, 'phone'), 'book');
    assert.equal(readContextIcon((await switchTo(b)).contextIcons, 'phone'), 'book');
    assert.deepEqual(server.writes, []);
  }
});

test('queues offline capture and move, resumes a partial PUT after a restart and syncs undo', async () => {
  const { store, server, sync, open } = setup();
  await open();
  await save(store, (snapshot) => ({ ...snapshot, collection: captureInInbox(snapshot.collection, 'Δοκιμή', day) }));
  server.intercept = () => { throw new Error('offline'); };
  await assert.rejects(sync, /offline/);
  await save(store, move);
  assert.equal((await store.read()).pending.length, 2);
  server.intercept = ({ method, file, body }) => {
    if (method === 'PUT' && file === 'inbox.txt' && body === '') throw new Error('connection lost');
  };
  await assert.rejects(sync, /connection lost/);
  assert.deepEqual(server.writes, ['inbox.txt', 'todo.txt']);
  assert.equal(server.files['inbox.txt'].text, day + ' Δοκιμή');
  assert.equal(server.files['todo.txt'].text, day + ' Δοκιμή');
  assert.equal((await store.read()).webdav.plan.writes[0].file, 'todo.txt');
  server.intercept = () => {};
  const recovered = await sync();
  assert.deepEqual(server.writes, ['inbox.txt', 'todo.txt', 'inbox.txt']);
  assert.equal(server.files['inbox.txt'].text, '');
  assert.equal(server.files['todo.txt'].text, day + ' Δοκιμή');
  assert.equal(recovered.pending.length, 0);
  await save(store, ({ undo }) => ({ collection: undo.collection, undo: null }), 'undo');
  await sync();
  assert.deepEqual(server.writes.slice(-2), ['inbox.txt', 'todo.txt']);
  assert.equal(server.files['inbox.txt'].text, day + ' Δοκιμή');
  assert.equal(server.files['todo.txt'].text, '');
});

test('only an exact change of archive order needs review against another edit', () => {
  const before = 'A\nB\nC\n', sorted = 'B\nC\nA\n', manual = 'C\nA\nB\n';
  assert.equal(mergeText(before, sorted, manual, 'done.txt'), undefined);
  assert.equal(mergeText(before, sorted, manual, 'todo.txt'), mergeText(before, sorted, manual));
  assert.equal(mergeText(' A\nB\n', 'A\nB\n', ' A\nB\nD\n', 'done.txt'), 'A\nB\nD\n');
  assert.equal(mergeText('\nA\n\nB\n', '\nA\nA\nB\n', '\nA\n\nB\nD\n', 'done.txt'), '\nA\nA\nB\nD\n');
  assert.equal(mergeText(before, before.replace('A\n', 'A\r\n'), before + 'D\n', 'done.txt'), 'A\r\nB\nC\nD\n');
});

for (const folder of [true, false]) {
  const early = 'x 2026-12-01 Call', late = 'x 2026-12-12 Follow up';
  const before = '\uFEFF' + early + '\r\n# note\n' + early + '\r\n' + late;
  const sorted = '\uFEFF' + late + '\r\n# note\n' + early + '\r\n' + early;
  const other = '\nx ' + day + ' External';
  const archive = () => {
    const fixture = setup({ 'done.txt': before });
    fixture.server.transport.localFolder = folder;
    return fixture;
  };
  const sort = ({ collection }) => ({
    collection: { ...collection, 'done.txt': sorted }, undo: { collection, message: 'Archive sorted' },
  });
  const undo = ({ undo }) => ({ collection: undo.collection, undo: null });

  test('archive sort cancels offline and undoes only done.txt after sync, folder ' + folder, async () => {
    const { store, server, sync, open } = archive();
    await open();
    await save(store, sort);
    await save(store, undo, 'undo');
    assert.deepEqual((await sync()).pending, []);
    assert.deepEqual(server.writes, []);
    await save(store, sort);
    server.write('inbox.txt', 'Unrelated');
    const saved = await sync();
    assert.equal(server.files['done.txt'].text, sorted);
    assert.equal(saved.snapshot.undo.collection['inbox.txt'], 'Unrelated');
    await save(store, undo, 'undo');
    assert.deepEqual((await sync()).pending, []);
    assert.deepEqual(server.writes, ['done.txt', 'done.txt']);
    assert.equal(server.files['done.txt'].text, before);
    assert.equal(server.files['inbox.txt'].text, 'Unrelated');
  });

  test('matching archive sort needs no PUT and a queued Undo respects a later edit, folder ' + folder, async () => {
    const { store, server, sync, open } = archive();
    await open();
    await save(store, sort);
    server.write('done.txt', sorted);
    assert.deepEqual((await sync()).pending, []);
    await save(store, undo, 'undo');
    server.write('done.txt', sorted + other);
    const pending = await sync();
    assert.deepEqual(pending.webdav.conflict, { file: 'done.txt', base: sorted, local: before, server: sorted + other });
    assert.equal(pending.pending[0].kind, 'undo');
    assert.deepEqual(server.writes, []);
  });

  test('archive sort losing If-Match waits for explicit conflict resolution, folder ' + folder, async () => {
    const { store, server, sync, open } = archive();
    await open();
    await save(store, sort);
    server.intercept = ({ method, file, body, etag }) => {
      if (method !== 'PUT' || file !== 'done.txt' || body !== sorted) return;
      assert.equal(etag, server.files[file].etag);
      server.intercept = () => {};
      server.write(file, before + other);
    };
    const pending = await sync();
    assert.deepEqual(pending.webdav.conflict, { file: 'done.txt', base: before, local: sorted, server: before + other });
    assert.deepEqual(server.writes, []);
    const review = await reviewConflict(pending, server.transport);
    assert.throws(() => resolutionTarget(review, { kind: 'device' }), /Review and edit done.txt/);
    await saveConflictResolution(store, server.transport, review, { kind: 'edit', contents: { 'done.txt': sorted + other } });
    const resolved = await sync();
    assert.equal(resolved.webdav.conflict, undefined);
    assert.deepEqual(resolved.pending, []);
    assert.equal(resolved.snapshot.undo, null);
    assert.equal(server.files['done.txt'].text, sorted + other);
  });

  test('an external archive reorder blocks an outstanding local append, folder ' + folder, async () => {
    const { store, server, sync, open } = archive();
    await open();
    await save(store, ({ collection }) => ({ collection: { ...collection, 'done.txt': before + other }, undo: null }));
    server.write('done.txt', sorted);
    const review = await reviewConflict(await sync(), server.transport);
    assert.equal(review.versions[0].deviceTarget, undefined);
    await saveConflictResolution(store, server.transport, review, { kind: 'server' });
    assert.equal((await sync()).snapshot.collection['done.txt'], sorted);
    assert.deepEqual(server.writes, []);
  });

  for (const changed of [true, false]) {
    test('resumes an interrupted archive sort, external change ' + changed + ', folder ' + folder, async () => {
      const { store, server, sync, open } = archive();
      await open();
      await save(store, sort);
      server.intercept = ({ method, file, body }) => {
        if (method !== 'PUT' || file !== 'done.txt' || body !== sorted) return;
        server.intercept = () => {};
        throw new Error('connection lost');
      };
      await assert.rejects(sync, /connection lost/);
      assert.equal((await store.read()).webdav.plan.writes[0].target, sorted);
      server.write('done.txt', changed ? before + other : sorted);
      const resumed = await sync();
      assert.deepEqual(server.writes, []);
      if (changed) {
        assert.equal(resumed.webdav.conflict.server, before + other);
        assert.equal(resumed.pending.length, 1);
        return;
      }
      assert.deepEqual(resumed.pending, []);
      assert.equal(resumed.snapshot.undo.collection['done.txt'], before);
      server.write('done.txt', sorted + other);
      const pulled = await sync();
      assert.equal(pulled.snapshot.collection['done.txt'], sorted + other);
      assert.equal(pulled.snapshot.undo, null);
    });
  }
}

test('undoes an offline move without issuing writes', async () => {
  const { store, server, sync, open } = setup({ 'inbox.txt': day + ' To move' });
  await open();
  await save(store, (snapshot) => move(snapshot, '2027-01-01'));
  await save(store, ({ undo }) => ({ collection: undo.collection, undo: null }), 'undo');
  assert.deepEqual((await sync()).pending, []);
  assert.deepEqual(server.writes, []);
  assert.equal(server.files['inbox.txt'].text, day + ' To move');
});

test('keeps an undo queued until a partially transmitted move is recovered', async () => {
  const item = day + ' To move';
  const { store, server, sync, open } = setup({ 'inbox.txt': item });
  await open();
  await save(store, (snapshot) => move(snapshot));
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt') throw new Error('offline');
  };
  await assert.rejects(sync, /offline/);
  await save(store, ({ undo }) => ({ collection: undo.collection, undo: null }), 'undo');
  assert.deepEqual((await store.read()).pending.map(({ kind }) => kind), ['edit', 'undo']);
  server.intercept = () => {};
  assert.deepEqual((await sync()).pending, []);
  assert.equal(server.files['inbox.txt'].text, item);
  assert.equal(server.files['todo.txt'].text, '');
});

test('merges disjoint edits without changing BOM, unaffected line endings or undo history', async () => {
  const original = '\uFEFFFirst id:a\r\nSecond id:b\nThird id:c';
  const { store, server, sync, open } = setup({ 'todo.txt': original });
  await open();
  await save(store, ({ collection }) => ({
    collection: { ...collection, 'todo.txt': original.replace('First', 'Local') },
    undo: { collection, message: 'Edited' },
  }));
  server.write('todo.txt', original.replace('Third', 'Remote'));
  await sync();
  assert.equal(server.files['todo.txt'].text, '\uFEFFLocal id:a\r\nSecond id:b\nRemote id:c');
  assert.equal((await store.read()).snapshot.undo.collection['todo.txt'], original.replace('Third', 'Remote'));
  assert.equal(mergeText('Record id:a due:2027-01-01', 'Renamed id:a due:2027-01-01', 'Record id:a due:2027-02-01'),
    'Renamed id:a due:2027-02-01');
  assert.equal(mergeText('Record due:2027-01-01', 'Renamed due:2027-01-01', 'Record due:2027-02-01'), undefined);
});

test('retains a same-field conflict and still syncs changes to unrelated files', async () => {
  const original = 'Original id:a\n';
  const { store, server, sync, open } = setup({ 'todo.txt': original });
  await open();
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'todo.txt': 'Local id:a\n' } }));
  await save(store, (snapshot) => ({ ...snapshot, collection: captureInInbox(snapshot.collection, 'Independent', day) }));
  server.write('todo.txt', 'Remote id:a\n');
  server.write('reference.txt', 'Shared reference');
  const result = await sync();
  assert.deepEqual(server.writes, ['inbox.txt']);
  assert.equal(result.pending.length, 1);
  assert.equal(result.snapshot.collection['todo.txt'], 'Local id:a\n');
  assert.equal(result.snapshot.collection['reference.txt'], 'Shared reference');
  assert.deepEqual(result.webdav.conflict, { file: 'todo.txt', base: original, local: 'Local id:a\n', server: 'Remote id:a\n' });
});

test('does not duplicate a record moved by another device to a different list', async () => {
  const original = day + ' Item id:shared';
  const { store, server, sync, open } = setup({ 'inbox.txt': original });
  await open();
  await save(store, move);
  server.write('inbox.txt', '');
  server.write('waitingfor.txt', original);
  const result = await sync();
  assert.deepEqual(server.writes, []);
  assert.equal(result.webdav.conflict.file, 'inbox.txt');
  assert.equal(server.files['todo.txt'].text, '');
});

test('looks for a remotely moved record in bounded batches before applying a deletion', async () => {
  const original = 'Item id:shared\n';
  const { store, server, sync, open } = setup({ 'inbox.txt': original });
  await open();
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'inbox.txt': '' } }));
  server.write('inbox.txt', '');
  server.write('done.txt', original);
  let observedSource = false;
  let running = 0;
  let peak = 0;
  server.intercept = async ({ method, file, etag }) => {
    if (method !== 'GET') return;
    if (!etag && file === 'inbox.txt') observedSource = true;
    if (!etag || !observedSource || (await store.read()).webdav.conflict) return;
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
  };
  const result = await sync();
  assert.equal(peak, 3);
  assert.deepEqual(server.writes, []);
  assert.equal(result.webdav.conflict.file, 'inbox.txt');
  assert.equal(result.webdav.conflict.uncertainMove, true);
  assert.equal(server.files['done.txt'].text, original);
});

test('keeps an overlapping move in conflict after the source write loses its ETag race', { timeout: 5000 }, async () => {
  const original = day + ' Shared item id:shared\n';
  const { store, server, open } = setup({ 'inbox.txt': original });
  const { store: other } = setup();
  await open();
  await openDavJournal(other, account, server.files);
  const moveTo = (file) => (snapshot) => ({
    ...snapshot, collection: { ...snapshot.collection, 'inbox.txt': '', [file]: original },
  });
  await save(store, moveTo('todo.txt'));
  await save(other, moveTo('reference.txt'));
  const barrier = Promise.withResolvers();
  let arrived = 0;
  server.intercept = async ({ method, file }) => {
    if (method !== 'PUT' || file !== 'inbox.txt') return;
    if (++arrived === 2) barrier.resolve();
    await barrier.promise;
  };
  const clients = [store, other];
  const results = await Promise.all(clients.map((client) => syncCollection(client, server.transport)));
  const losing = results.findIndex((result) => result.webdav.conflict?.uncertainMove);
  assert.notEqual(losing, -1);
  assert.equal(results[1 - losing].pending.length, 0);
  assert.equal(results[losing].pending.length, 1);
  assert.equal(server.files['inbox.txt'].text, '');
  assert.equal(server.files['todo.txt'].text, original);
  assert.equal(server.files['reference.txt'].text, original);

  const losingStore = clients[losing];
  server.intercept = () => {};
  const retry = await syncCollection(losingStore, server.transport);
  assert.equal(retry.webdav.conflict.uncertainMove, true);
  assert.equal(retry.pending.length, 1);
  assert.equal(retry.webdav.parked[0].uncertainSource, 'inbox.txt');
  server.files['inbox.txt'] = retry.webdav.parked[0].writes.find(({ file }) => file === 'inbox.txt').observed;
  const beforeRetry = [...server.writes];
  assert.equal((await syncCollection(losingStore, server.transport)).webdav.conflict.uncertainMove, true);
  assert.deepEqual(server.writes, beforeRetry);
  server.write('inbox.txt', 'Independent capture\n');
  const updated = await syncCollection(losingStore, server.transport);
  assert.equal(updated.webdav.conflict.uncertainMove, true);
  const review = await reviewConflict(updated, server.transport);
  assert.equal(review.uncertainMove, true);
  assert.deepEqual(review.versions.map(({ file }) => file), ['inbox.txt', 'todo.txt', 'reference.txt']);
  const preserve = { 'inbox.txt': 'Independent capture\n' };
  await assert.rejects(() => saveConflictResolution(losingStore, server.transport, review, { kind: 'edit', contents: preserve }), /duplicate the ID/);
  const duplicate = losing === 0 ? 'todo.txt' : 'reference.txt';
  const surviving = losing === 0 ? 'reference.txt' : 'todo.txt';
  await saveConflictResolution(losingStore, server.transport, review, { kind: 'edit', contents: { ...preserve, [duplicate]: '' } });
  const resolved = await syncCollection(losingStore, server.transport);
  assert.equal(resolved.webdav.conflict, undefined);
  assert.equal(resolved.pending.length, 0);
  assert.equal(server.files['inbox.txt'].text, 'Independent capture\n');
  assert.equal(server.files[duplicate].text, '');
  assert.equal(server.files[surviving].text, original);
});

test('does not assume ownership after a lost response to an ID-less move source write', async () => {
  const original = day + ' Item without an ID';
  const { store, server, open, sync } = setup({ 'inbox.txt': original });
  await open();
  await save(store, move);
  const transport = async (request) => {
    const response = await server.transport(request);
    if (request.method === 'PUT' && request.file === 'inbox.txt') throw new Error('response lost');
    return response;
  };
  await assert.rejects(() => syncCollection(store, transport), /response lost/);
  assert.equal(server.files['inbox.txt'].text, '');
  assert.equal(server.files['todo.txt'].text, original);
  const sent = [...server.writes];
  const recovered = await sync();
  assert.equal(recovered.webdav.conflict.uncertainMove, true);
  assert.equal(recovered.pending.length, 1);
  assert.deepEqual(server.writes, sent);
  const review = await reviewConflict(recovered, server.transport);
  await saveConflictResolution(store, server.transport, review, { kind: 'edit', contents: {} });
  assert.equal((await sync()).pending.length, 0);
  assert.deepEqual(server.writes, sent);
});

test('requires explicit review of overlapping moves from repeated ID-less lines', { timeout: 5000 }, async () => {
  const item = 'Same raw item\n';
  const { store, server, open } = setup({ 'inbox.txt': item.repeat(2) });
  const { store: other } = setup();
  await open();
  await openDavJournal(other, account, server.files);
  for (const [client, file] of [[store, 'todo.txt'], [other, 'reference.txt']]) {
    await save(client, (snapshot) => ({
      ...snapshot, collection: { ...snapshot.collection, 'inbox.txt': item, [file]: item },
    }));
  }
  const barrier = Promise.withResolvers();
  let arrived = 0;
  server.intercept = async ({ method, file }) => {
    if (method !== 'PUT' || file !== 'inbox.txt') return;
    if (++arrived === 2) barrier.resolve();
    await barrier.promise;
  };
  const clients = [store, other];
  const results = await Promise.all(clients.map((client) => syncCollection(client, server.transport)));
  const losing = results.findIndex((result) => result.webdav.conflict?.uncertainMove);
  assert.notEqual(losing, -1);
  server.intercept = () => {};
  const review = await reviewConflict(results[losing], server.transport);
  assert.deepEqual(review.versions.map(({ file, deviceTarget }) => [file, deviceTarget]),
    [['inbox.txt', undefined], ['todo.txt', undefined], ['reference.txt', undefined]]);
  await assert.rejects(() => saveConflictResolution(clients[losing], server.transport, review, { kind: 'edit', contents: {} }),
    /review and edit/i);
});

test('keeps the source after a conditional write loses a race at the destination', async () => {
  const original = day + ' Item id:shared';
  const { store, server, sync, open } = setup({ 'inbox.txt': original });
  await open();
  await save(store, move);
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'todo.txt') server.write(file, 'Racing device');
  };
  const result = await sync();
  assert.deepEqual(server.writes, []);
  assert.equal(result.webdav.conflict.server, 'Racing device');
  assert.equal(server.files['inbox.txt'].text, original);
  assert.equal(result.pending.length, 1);
});

async function createConflict(base = 'Original id:a\r\n', local = 'Local id:a\r\n', remote = 'Remote id:a\r\n', rest = {}) {
  const fixture = setup({ ...rest, 'todo.txt': base });
  const { open, store, server, sync } = fixture;
  await open();
  await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'todo.txt': local } }));
  server.write('todo.txt', remote);
  const conflict = await sync();
  assert.ok(conflict.webdav.conflict);
  const review = await reviewConflict(conflict, server.transport);
  return { ...fixture, review };
}

for (const [kind, expected] of [['device', 'Local'], ['server', 'Remote'], ['edit', 'Merged']]) {
  test(`applies the ${kind} conflict resolution and retains the original versions until sync confirms it`, async () => {
    const { store, server, sync, review } = await createConflict();
    const staged = await saveConflictResolution(store, server.transport, review, kind === 'edit'
      ? { kind, contents: { 'todo.txt': expected + ' id:a\n' } } : { kind });
    assert.ok(staged.webdav.resolution);
    assert.equal(staged.webdav.conflict.local, 'Local id:a\r\n');
    assert.equal(staged.pending.length, 1);
    assert.equal(server.files['todo.txt'].text, 'Remote id:a\r\n');
    const resolved = await sync();
    assert.equal(resolved.webdav.conflict, undefined);
    assert.equal(resolved.webdav.resolution, undefined);
    assert.equal(resolved.pending.length, 0);
    assert.equal(server.files['todo.txt'].text, expected + ' id:a\r\n');
  });
}

test('keeps both standalone versions with the previewed IDs and excludes linked or ID-less records', async () => {
  const { store, server, sync, review } = await createConflict();
  assert.ok(review.duplicate?.newId);
  assert.notEqual(review.duplicate.newId, review.duplicate.id);
  const preview = resolutionTarget(review, { kind: 'both' });
  await saveConflictResolution(store, server.transport, review, { kind: 'both' });
  await sync();
  assert.equal(server.files['todo.txt'].text, `Remote id:a\r\nLocal id:${review.duplicate.newId}\r\n`);
  assert.equal(server.files['todo.txt'].text, preview['todo.txt']);
  const linked = await createConflict('Original id:a\r\n', 'Local id:a\r\n', 'Remote id:a\r\n',
    { 'waitingfor.txt': 'Follow after:a\n' });
  assert.equal(linked.review.duplicate, undefined);
  const idless = await createConflict('Original\n', 'Local\n', 'Remote\n');
  assert.equal(idless.review.duplicate, undefined);
});

test('keeping both versions skips an ID still referenced by an archived prerequisite', async (t) => {
  let draw = 0;
  t.mock.method(crypto, 'getRandomValues', (values) => values.fill(draw++));
  const archived = 'x Historical action after:aaaaaa,t0\n';
  const { store, server, sync, review } = await createConflict(undefined, undefined, undefined,
    { 'done.txt': archived });
  assert.match(review.duplicate?.newId ?? '', /^(bbbbbb|t1)$/u);
  assert.equal(draw, 2);
  await saveConflictResolution(store, server.transport, review, { kind: 'both' });
  await sync();
  assert.match(server.files['todo.txt'].text, new RegExp(`Local id:${review.duplicate.newId}\\r\\n`, 'u'));
  assert.equal(server.files['done.txt'].text, archived);
});

test('summarizes disjoint line changes and leaves out common lines including repeated ones', () => {
  assert.deepEqual(summarizeTextChanges('first\nrepeat\nkeep\nrepeat\nlast', 'one\nrepeat\nkeep\nrepeat\ntwo'),
    { removed: ['first', 'last'], added: ['one', 'two'] });
  assert.deepEqual(summarizeTextChanges('\uFEFFfirst\r\nlast\n', 'first\nlast'), { removed: [], added: [] });
  assert.deepEqual(summarizeTextChanges('', '\nnew'), { removed: [], added: ['', 'new'] });
  assert.equal(summarizeTextChanges('old\n'.repeat(500), 'new\n'.repeat(500)), undefined);
});

test('rejects a stale review and preserves the pending operation without remote writes', async () => {
  const { store, server, review } = await createConflict();
  server.write('todo.txt', 'Changed while the review was open id:a\r\n');
  await assert.rejects(() => saveConflictResolution(store, server.transport, review, { kind: 'device' }), /server version changed/i);
  assert.equal((await store.read()).pending.length, 1);
  assert.deepEqual(server.writes, []);
});

test('conflict resolution waits for attachments linked with an encoded path', async () => {
  const { store, server } = await createConflict();
  const current = await store.read();
  const path = 'files/Travel%20plans/brief.pdf';
  const next = advanceJournal(current, { uploads: [{ id: '41f531f4-c41a-400a-834f-7c3d69559a6a', path, state: 'queued' }] });
  assert.equal((await store.compareAndWrite(current.revision, next)).saved, true);
  const review = await reviewConflict(next, server.transport);
  await assert.rejects(() => saveConflictResolution(store, server.transport, review, {
    kind: 'edit', contents: { 'todo.txt': `Merged id:a file:${path}\n` },
  }), /Sync the pending attachments/);
  assert.deepEqual(server.writes, []);
});

test('choosing This device preserves an unrelated server edit alongside the conflicting record', async () => {
  const { store, server, sync, review } = await createConflict(
    'Original id:a\r\nSeparate id:b\n', 'Local id:a\r\nSeparate id:b\n', 'Remote id:a\r\nUpdated id:b\n',
  );
  assert.equal(review.versions[0].deviceTarget, 'Local id:a\r\nUpdated id:b\n');
  await saveConflictResolution(store, server.transport, review, { kind: 'device' });
  await sync();
  assert.equal(server.files['todo.txt'].text, 'Local id:a\r\nUpdated id:b\n');
});

test('requires a manual merge when choosing the device file could drop an unrelated server capture', async () => {
  const { store, server, sync, review } = await createConflict(
    'Original\r\nSeparate\n', 'Local\r\nSeparate\n', 'Remote\r\nSeparate\nExternal capture\n',
  );
  assert.equal(review.versions[0].deviceTarget, undefined);
  await assert.rejects(() => saveConflictResolution(store, server.transport, review, { kind: 'device' }), /unrelated server changes/);
  await assert.rejects(() => saveConflictResolution(store, server.transport, review, { kind: 'edit', contents: {} }), /unrelated server changes/);
  assert.deepEqual(server.writes, []);
  await saveConflictResolution(store, server.transport, review, {
    kind: 'edit', contents: { 'todo.txt': 'Local\nSeparate\nExternal capture\n' },
  });
  await sync();
  assert.equal(server.files['todo.txt'].text, 'Local\r\nSeparate\nExternal capture\n');
});

test('requires a manual merge when a title conflict overlaps an independent server date edit', async () => {
  for (const suffix of ['', 'Separate id:b\n']) {
    const { store, server, sync, review } = await createConflict(
      'Original title due:2027-01-01 id:a\n' + suffix,
      'My title due:2027-01-01 id:a\n' + suffix,
      'Server title due:2027-02-01 id:a\n' + suffix,
    );
    assert.equal(review.versions[0].deviceTarget, undefined);
    await assert.rejects(() => saveConflictResolution(store, server.transport, review, { kind: 'device' }), /unrelated server changes/);
    const result = 'My title due:2027-02-01 id:a\n' + suffix;
    await saveConflictResolution(store, server.transport, review, { kind: 'edit', contents: { 'todo.txt': result } });
    await sync();
    assert.equal(server.files['todo.txt'].text, result);
  }
});

test('requires a manual merge when both sides relink different occurrences of file metadata', async () => {
  const { store, server, sync, review } = await createConflict(
    'Read file:original-a.pdf file:original-b.pdf id:a\n',
    'Read file:local-a.pdf file:original-b.pdf id:a\n',
    'Read file:original-a.pdf file:remote-b.pdf id:a\n',
  );
  assert.equal(review.versions[0].deviceTarget, undefined);
  const result = 'Read file:local-a.pdf file:remote-b.pdf id:a\n';
  await saveConflictResolution(store, server.transport, review, { kind: 'edit', contents: { 'todo.txt': result } });
  await sync();
  assert.equal(server.files['todo.txt'].text, result);
});

test('retains the chosen resolution when offline and protects later server changes', async () => {
  const { store, server, review, sync } = await createConflict();
  await saveConflictResolution(store, server.transport, review, { kind: 'device' });
  server.intercept = ({ method }) => { if (method === 'PUT') throw new Error('offline'); };
  await assert.rejects(sync, /offline/);
  assert.ok((await store.read()).webdav.resolution);
  server.intercept = () => {};
  server.write('todo.txt', 'Another update id:a\r\n');
  const conflicted = await sync();
  assert.equal(conflicted.webdav.conflict.server, 'Another update id:a\r\n');
  assert.deepEqual(server.writes, []);
  const fresh = await reviewConflict(conflicted, server.transport);
  await saveConflictResolution(store, server.transport, fresh, { kind: 'server' });
  assert.equal((await sync()).webdav.resolution, undefined);
  assert.equal(server.files['todo.txt'].text, 'Another update id:a\r\n');
});

test('names a WebDAV-locked list and retries the saved resolution after it unlocks', async () => {
  const { store, server, review, sync } = await createConflict();
  await saveConflictResolution(store, server.transport, review, { kind: 'device' });
  let rejected = 0;
  const locked = (request) => {
    if (request.method === 'PUT' && request.file === 'todo.txt') {
      rejected++;
      return { status: 423 };
    }
    return server.transport(request);
  };
  await assert.rejects(() => syncCollection(store, locked), { status: 423, message: /locked todo\.txt/ });
  assert.equal(rejected, 1);
  assert.equal(server.files['todo.txt'].text, 'Remote id:a\r\n');
  assert.equal((await store.read()).pending.length, 1);
  assert.ok((await store.read()).webdav.resolution);
  assert.equal((await sync()).pending.length, 0);
  assert.deepEqual(server.writes, ['todo.txt']);
});

test('finishes a partly written move once after the source list unlocks', async () => {
  const original = day + ' Move';
  const { store, server, open, sync } = setup({ 'inbox.txt': original });
  await open();
  await save(store, (snapshot) => move(snapshot));
  const locked = (request) => request.method === 'PUT' && request.file === 'inbox.txt'
    ? { status: 423 } : server.transport(request);
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(() => syncCollection(store, locked), { status: 423, message: /locked inbox\.txt/ });
    const journal = await store.read();
    assert.equal(journal.pending.length, 1);
    assert.ok(journal.webdav.plan);
    assert.equal(server.files['inbox.txt'].text, original);
    assert.deepEqual(server.writes, ['todo.txt']);
  }
  const result = await sync();
  assert.equal(result.pending.length, 0);
  assert.equal(result.webdav.conflict, undefined);
  assert.deepEqual(server.writes, ['todo.txt', 'inbox.txt']);
  assert.equal(server.files['inbox.txt'].text, '');
  assert.equal(server.files['todo.txt'].text.match(/Move/gu).length, 1);
});

test('accepts a verified WebDAV resolution that is already on the server after a 423', async () => {
  const { store, server, review } = await createConflict();
  await saveConflictResolution(store, server.transport, review, { kind: 'device' });
  let attempts = 0;
  const responseLost = (request) => {
    if (request.method === 'PUT' && request.file === 'todo.txt') {
      attempts++;
      server.write(request.file, request.body);
      return { status: 423 };
    }
    return server.transport(request);
  };
  const result = await syncCollection(store, responseLost);
  assert.equal(attempts, 1);
  assert.equal(result.pending.length, 0);
  assert.equal(result.webdav.resolution, undefined);
  assert.equal(result.webdav.conflict, undefined);
});

test('conflict review batches all list reads and rechecks even unrelated lists before staging a choice', async () => {
  const { store, server } = await createConflict();
  const reads = [];
  let running = 0;
  let peak = 0;
  server.intercept = async (request) => {
    reads.push(request);
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
  };
  const review = await reviewConflict(await store.read(), server.transport);
  assert.deepEqual(reads.map(({ file }) => file), collectionFiles);
  const known = (await store.read()).webdav.files;
  assert.ok(reads.every(({ file, etag, parallelRead }) => parallelRead && etag === known[file].etag));
  assert.equal(review.remote['todo.txt'].text, 'Remote id:a\r\n');
  assert.equal(peak, 3);

  reads.length = 0;
  server.write(collectionFiles.at(-1), 'Unrelated revision');
  await assert.rejects(() => saveConflictResolution(store, server.transport, review, { kind: 'device' }),
    new RegExp(`version changed for ${collectionFiles.at(-1)}`));
  assert.deepEqual(reads.map(({ file }) => file), collectionFiles);
  assert.ok(reads.every(({ file, etag, parallelRead }) => parallelRead && etag === review.remote[file].etag));
  assert.equal((await store.read()).webdav.resolution, undefined);
  assert.deepEqual(server.writes, []);
});

test('conflict resolution uses fresh ETags when the reviewed text has not changed', async () => {
  const { store, server, sync, review } = await createConflict();
  for (const file of ['todo.txt', 'reference.txt']) server.write(file, server.files[file].text);
  const currentEtag = server.files['todo.txt'].etag;
  assert.notEqual(currentEtag, review.remote['todo.txt'].etag);
  const staged = await saveConflictResolution(store, server.transport, review, { kind: 'device' });
  assert.equal(staged.webdav.resolution.writes[0].observed.etag, currentEtag);
  const result = await sync();
  assert.equal(result.pending.length, 0);
  assert.equal(result.webdav.conflict, undefined);
  assert.deepEqual(server.writes, ['todo.txt']);
});

test('selecting Server compensates an interrupted move without deleting the updated source', async () => {
  const original = day + ' Move id:shared';
  const { store, server, open, sync } = setup({ 'inbox.txt': original });
  await open();
  await save(store, move);
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt') {
      server.write(file, day + ' Updated by another device id:shared');
      server.intercept = () => {};
    }
  };
  const partial = await sync();
  assert.equal(partial.webdav.conflict.file, 'inbox.txt');
  assert.equal(partial.webdav.parked.length, 1);
  assert.equal(server.files['todo.txt'].text, original);
  await save(store, (snapshot) => ({
    ...snapshot, collection: { ...snapshot.collection, 'reference.txt': 'Independent reference' },
  }));
  const independent = await sync();
  assert.equal(server.files['reference.txt'].text, 'Independent reference');
  assert.equal(independent.pending.length, 1);
  const review = await reviewConflict(independent, server.transport);
  assert.deepEqual(review.versions.map(({ file }) => file), ['inbox.txt', 'todo.txt']);
  assert.equal(review.serverTargets['todo.txt'], '');
  await saveConflictResolution(store, server.transport, review, { kind: 'server' });
  const resolved = await sync();
  assert.equal(resolved.pending.length, 0);
  assert.equal(resolved.webdav.plan, undefined);
  assert.deepEqual(resolved.webdav.parked, []);
  assert.equal(server.files['todo.txt'].text, '');
  assert.equal(server.files['inbox.txt'].text, day + ' Updated by another device id:shared');
});

test('reopening a stale resolution still reverses the original half-move', async () => {
  const { store, server, open, sync } = setup({ 'inbox.txt': day + ' Move id:shared' });
  await open();
  await save(store, move);
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt') {
      server.write(file, day + ' First edit id:shared');
      server.intercept = () => {};
    }
  };
  const first = await reviewConflict(await sync(), server.transport);
  await saveConflictResolution(store, server.transport, first, { kind: 'server' });
  server.write('inbox.txt', day + ' Second edit id:shared');
  const again = await reviewConflict(await sync(), server.transport);
  assert.equal(again.serverTargets['todo.txt'], '');
  await saveConflictResolution(store, server.transport, again, { kind: 'server' });
  const result = await sync();
  assert.equal(result.pending.length, 0);
  assert.equal(server.files['inbox.txt'].text, day + ' Second edit id:shared');
  assert.equal(server.files['todo.txt'].text, '');
});

test('restores a missing file only after explicit resolution and preserves editor line endings', async () => {
  const fixture = setup({ 'todo.txt': '\uFEFFα\r\nβ\nγ\r' });
  await fixture.open();
  // A deleted list with a pending change on this device still needs review.
  await save(fixture.store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'todo.txt': '\uFEFFα\r\nβ!\nγ\r' } }));
  delete fixture.server.files['todo.txt'];
  const conflict = await fixture.sync();
  assert.equal(conflict.webdav.conflict.server, null);
  const review = await reviewConflict(conflict, fixture.server.transport);
  assert.equal(review.serverTargets, undefined);
  await saveConflictResolution(fixture.store, fixture.server.transport, review, { kind: 'device' });
  const result = await fixture.sync();
  assert.equal(result.webdav.conflict, undefined);
  assert.equal(fixture.server.files['todo.txt'].text, '\uFEFFα\r\nβ!\nγ\r');
  assert.equal(preserveEditorEndings('\uFEFFα\r\nβ\nγ\r', '\uFEFFα\nΒ\nγ\n'), '\uFEFFα\r\nΒ\nγ\r');
});

test('keeps independently identical captures pending for conflict review', async () => {
  const { store, server, sync, open } = setup();
  await open();
  await save(store, (snapshot) => ({
    ...snapshot, collection: captureInInbox(snapshot.collection, 'Buy milk', day),
  }));
  const local = (await store.read()).snapshot.collection['inbox.txt'];
  server.write('inbox.txt', local);
  const review = await sync();
  assert.equal(review.webdav.conflict?.file, 'inbox.txt');
  assert.equal(review.pending.length, 1);
  assert.deepEqual(server.writes, []);
});

test('BF-14: the same record with an id: added on two devices merges without review', async () => {
  const { store, server, sync, open } = setup({ 'ticklers.txt': 'Renew passport id:pp7 t:2026-01-01\n' });
  await open();
  await save(store, (snapshot) => ({
    ...snapshot, collection: { ...snapshot.collection, 'ticklers.txt': '', 'inbox.txt': 'Renew passport id:pp7\n' },
  }));
  server.write('ticklers.txt', '');
  server.write('inbox.txt', 'Renew passport id:pp7\n');
  const synced = await sync();
  assert.equal(synced.webdav.conflict, undefined);
  assert.equal(synced.pending.length, 0);
  assert.equal(server.files['inbox.txt'].text, 'Renew passport id:pp7\n');
});

test('keeps the move pending if the confirmed destination disappears during source removal', async () => {
  const { store, server, sync, open } = setup({ 'inbox.txt': 'Buy milk' });
  await open();
  await save(store, move);
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt') server.write('todo.txt', '');
  };
  const review = await sync();
  assert.equal(review.webdav.conflict?.file, 'todo.txt');
  assert.equal(review.pending.length, 1);
  assert.match(review.snapshot.collection['todo.txt'], /Buy milk/);
});

test('BF-07: switches to another collection only when nothing waits to sync', async () => {
  const { store, server, open } = setup({ 'inbox.txt': 'Old collection item\n' });
  await open();
  const other = { endpoint: 'https://test.invalid/other/', username: 'test' };
  await assert.rejects(() => openDavJournal(store, other, server.files), /already saved/);
  await save(store, (snapshot) => ({ ...snapshot, collection: captureInInbox(snapshot.collection, 'Unsynced', day) }));
  await assert.rejects(() => openDavJournal(store, other, server.files, true), /Sync the changes/);
  const clean = setup({ 'inbox.txt': 'Old collection item\n' });
  await clean.open();
  const files = Object.fromEntries(collectionFiles.map((file) => [file, { text: file === 'inbox.txt' ? 'New collection\n' : '', etag: '"n"' }]));
  const switched = await openDavJournal(clean.store, other, files, true);
  assert.equal(switched.webdav.account.endpoint, other.endpoint);
  assert.equal(switched.snapshot.collection['inbox.txt'], 'New collection\n');
  assert.equal(switched.revision, 1);
});

test('BF-36: lines added at the end of the same list on two devices merge without review', () => {
  assert.equal(mergeText('A\n', 'A\nLocal\n', 'A\nRemote\n'), 'A\nRemote\nLocal\n');
  assert.equal(mergeText('', 'Local\n', 'Remote\n'), 'Remote\nLocal\n');
  assert.equal(mergeText('A\nB', 'A\nB\nLocal', 'A\nB\nRemote'), 'A\nB\nRemote\nLocal');
  assert.equal(mergeText('A\r\n', 'A\r\nLocal', 'A\r\nRemote'), 'A\r\nRemote\r\nLocal');
  // The same new text or the same new ID on both sides still needs review.
  assert.equal(mergeText('A\n', 'A\nSame\n', 'A\nSame \n'), undefined);
  assert.equal(mergeText('A\n', 'A\nOne id:k3\n', 'A\nTwo id:k3\n'), undefined);
  // Editing an unterminated last line stays an edit of that line.
  assert.equal(mergeText('A\nB', 'A\nBx', 'A\nB\nRemote'), 'A\nBx\nRemote');
});

test('a record that one device deleted and the other only reordered stays deleted', () => {
  for (const id of ['', ' id:a']) {
    const [a, b, c] = [`A${id}\n`, 'B\n', 'C\n'];
    assert.equal(mergeText(a + b + c, b + c, b + c + a), b + c);
    assert.equal(mergeText(a + b + c, b + c + a, b + c), b + c);
  }
  // Text that also changed is not thrown away without asking.
  assert.equal(mergeText('A id:a\nB\nC\n', 'B\nC\n', 'B\nC\nA changed id:a\n'), undefined);
});

test('BF-36: two offline Inbox captures sync without a conflict', async () => {
  const { store, server, sync, open } = setup({ 'inbox.txt': 'Existing id:e1\n' });
  await open();
  await save(store, (snapshot) => ({
    ...snapshot, collection: captureInInbox(snapshot.collection, 'Buy milk', day),
  }));
  server.write('inbox.txt', 'Existing id:e1\nCall Anna id:r1\n');
  const synced = await sync();
  assert.equal(synced.webdav.conflict, undefined);
  assert.equal(synced.pending.length, 0);
  assert.match(server.files['inbox.txt'].text, /^Existing id:e1\nCall Anna id:r1\n.*Buy milk.*\n$/u);
});

test('replans an Inbox capture after a concurrent append rejects its conditional PUT', async () => {
  const { store, server, sync, open } = setup();
  await open();
  await save(store, (snapshot) => ({
    ...snapshot, collection: captureInInbox(snapshot.collection, 'Buy milk', day),
  }));
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt') {
      server.intercept = () => {};
      server.write(file, 'Call Anna\n');
    }
  };
  const synced = await sync();
  assert.equal(synced.webdav.conflict, undefined);
  assert.deepEqual(synced.pending, []);
  assert.equal(server.files['inbox.txt'].text, `Call Anna\n${day} Buy milk`);
});

test('reports an unchanged refresh without committing another journal revision', async () => {
  const { store, server, open } = setup();
  const opened = await open();
  const refreshes = [];
  store.compareAndWrite = () => assert.fail('an unchanged refresh must not rewrite the journal');
  const synced = await syncCollection(store, server.transport, undefined, undefined, (at) => refreshes.push(at));
  assert.equal(synced.revision, opened.revision);
  assert.equal(refreshes.length, 1);
});

async function queueSingleCapture(store, confirmed) {
  if (confirmed) {
    const journal = await store.read();
    const next = advanceJournal(journal, { webdav: { ...journal.webdav, conditionalWrites: true } });
    assert.equal((await store.compareAndWrite(journal.revision, next)).saved, true);
  }
  await save(store, (snapshot) => ({ ...snapshot, collection: captureInInbox(snapshot.collection, 'Buy milk', day) }));
}

for (const state of ['warm', 'cold', 'changed local head']) {
  test('the ' + state + ' single-file plan reads the source as needed and verifies its write', async () => {
    const { store, server, open } = setup();
    await open();
    await queueSingleCapture(store, state !== 'cold');
    const calls = [];
    server.intercept = ({ method, file, etag, parallelRead }) => {
      if (file === 'inbox.txt') calls.push(method === 'PUT' ? method : parallelRead ? (etag ? 'refresh' : 'prepare') : 'read');
    };
    const beforeWrite = state === 'changed local head' ? async (journal) => {
      const next = advanceJournal(journal, {});
      assert.equal((await store.compareAndWrite(journal.revision, next)).saved, true);
    } : undefined;
    const result = await syncCollection(store, server.transport, undefined, beforeWrite);
    assert.deepEqual(result.pending, []);
    assert.deepEqual(calls, ['refresh', 'prepare', ...(state === 'warm' ? [] : ['read']), 'PUT', 'read', 'refresh']);
    assert.deepEqual(server.writes, ['inbox.txt']);
  });
}

test('a concurrent edit after the warm observation is preserved by If-Match and replanning', async () => {
  const { store, server, open } = setup();
  await open();
  await queueSingleCapture(store, true);
  const calls = [];
  let inject = true;
  const transport = async (request) => {
    if (request.method === 'PUT' && request.file === 'inbox.txt' && inject) {
      inject = false;
      const source = server.files['inbox.txt'];
      assert.equal(request.etag, source.etag);
      server.write('inbox.txt', 'Remote entry\n');
    }
    const reply = await server.transport(request);
    if (request.file === 'inbox.txt' && request.method === 'PUT') calls.push(reply.status);
    return reply;
  };
  assert.deepEqual((await syncCollection(store, transport)).pending, []);
  assert.deepEqual(calls, [412, 204]);
  assert.deepEqual(server.writes, ['inbox.txt']);
  assert.equal(server.files['inbox.txt'].text, 'Remote entry\n' + day + ' Buy milk');
});

test('a lost response to an eligible warm write keeps the persisted plan and verifies the server before resuming', async () => {
  const { store, server, sync, open } = setup();
  await open();
  await queueSingleCapture(store, true);
  const transport = async (request) => {
    const reply = await server.transport(request);
    if (request.method === 'PUT' && request.file === 'inbox.txt') {
      assert.equal(reply.status, 204);
      throw new Error('Response lost');
    }
    return reply;
  };
  await assert.rejects(syncCollection(store, transport), /Response lost/u);
  assert.equal((await store.read()).webdav.plan.writes[0].file, 'inbox.txt');
  const reads = [];
  server.intercept = ({ method, file, parallelRead }) => {
    if (file === 'inbox.txt' && method === 'GET') reads.push(parallelRead ? 'refresh' : 'verify');
  };
  const resumed = await sync();
  assert.equal(resumed.pending.length, 1);
  assert.equal(resumed.webdav.conflict.local, day + ' Buy milk');
  assert.deepEqual(reads, ['refresh', 'verify', 'refresh']);
  assert.deepEqual(server.writes, ['inbox.txt']);
  assert.equal(server.files['inbox.txt'].text, day + ' Buy milk');
});

test('a locked warm Calendar transfer cannot claim an identical list entry written by another client', async () => {
  const { store, server, open } = setup();
  const journal = await open();
  const calendarUrl = 'https://calendar.test/work/';
  const calendarAccount = { endpoint: 'https://calendar.test/', username: 'test',
    calendars: [{ url: calendarUrl, visible: true, access: 'writable' }] };
  const source = { calendar: calendarUrl, url: calendarUrl + 'original.ics', etag: '"calendar"',
    data: newCalendarEvent({ ...emptyEventDraft(day, calendarUrl), title: 'Planning session', zone: 'UTC' }, 'original') };
  const [event] = calendarSearchEntries(source);
  const withTransfer = beginMoveToList(journal, calendarAccount, event, 'incoming', 'reference.txt', day + ' Planning session', {}, [], true);
  withTransfer.webdav.conditionalWrites = true;
  assert.equal((await store.compareAndWrite(journal.revision, withTransfer)).saved, true);
  const calendar = {
    account: calendarAccount,
    transport: () => assert.fail('The original Calendar event must stay untouched'),
    readCache: async () => ({ calendars: [calendarUrl], resources: [source], changes: [] }),
    serialize: (task) => task(),
  };
  let locked = 0;
  const transport = async (request) => {
    if (request.method === 'PUT' && request.file === 'reference.txt') {
      locked++;
      assert.equal(request.etag, server.files['reference.txt'].etag);
      server.write('reference.txt', request.body);
      return { status: 423 };
    }
    return server.transport(request);
  };
  const guardedSync = () => syncCollection(store, transport, undefined,
    (current, operations) => verifyCalendarDestinations(current, operations, calendar, transport));
  const first = await guardedSync();
  assert.equal(first.webdav.conflict?.file, 'reference.txt');
  assert.deepEqual(await syncCalendarTransfers(store, transport, calendar, () => {}), []);
  const resumed = await guardedSync();
  assert.equal(resumed.webdav.conflict?.file, 'reference.txt');
  const held = await store.read();
  assert.equal(locked, 1);
  assert.equal(held.pending[0].revision, held.calendarTransfers[0].addition);
  assert.equal(server.files['reference.txt'].text, day + ' Planning session');
  assert.deepEqual(server.writes, []);
});

test('a busy Inbox retries on the next refresh without parking an unsent plan', async () => {
  const { store, server, sync, open } = setup();
  await open();
  await save(store, (snapshot) => ({
    ...snapshot, collection: captureInInbox(snapshot.collection, 'Buy milk', day),
  }));
  let competingWrites = 0;
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt' && competingWrites < 2) {
      server.write(file, server.files[file].text + `Remote entry ${++competingWrites}\n`);
    }
  };
  const first = await sync();
  assert.equal(first.pending.length, 1);
  assert.equal(first.webdav.plan, undefined);
  assert.equal(first.webdav.conflict, undefined);
  assert.deepEqual((await sync()).pending, []);
  assert.equal(server.files['inbox.txt'].text, `Remote entry 1\nRemote entry 2\n${day} Buy milk`);
});

test('a concurrent identical capture is still ambiguous when it arrives after planning the write', async () => {
  const { store, server, sync, open } = setup();
  await open();
  await save(store, (snapshot) => ({
    ...snapshot, collection: captureInInbox(snapshot.collection, 'Buy milk', day),
  }));
  server.intercept = ({ method, file, body }) => {
    if (method === 'PUT' && file === 'inbox.txt') {
      server.intercept = () => {};
      server.write(file, body);
    }
  };
  const synced = await sync();
  assert.equal(synced.pending.length, 1);
  assert.equal(synced.webdav.conflict?.file, 'inbox.txt');
  assert.deepEqual(server.writes, []);
});

// BF-33: interrupt every request of a sync (before the server applies it, or after with a lost response),
// and every journal write, then sync again. The result must match an uninterrupted sync.
async function interruptedScenario(prepare, fault) {
  const env = setup({ 'inbox.txt': 'Keep id:k1\n' + day + ' To move id:m1\n', 'todo.txt': 'Existing id:e1\n' });
  await env.open();
  await prepare(env);
  const transport = env.server.transport;
  const compareAndWrite = env.store.compareAndWrite;
  let requests = 0;
  let journalWrites = 0;
  env.server.transport = async (request) => {
    const index = requests++;
    if (fault?.kind === 'before' && fault.at === index) throw new Error('The WebDAV server is unreachable.');
    const response = await transport(request);
    if (fault?.kind === 'after' && fault.at === index) throw new Error('The WebDAV server is unreachable.');
    return response;
  };
  env.store.compareAndWrite = async (expected, next) => {
    if (fault?.kind === 'journal' && fault.at === journalWrites++) throw new Error('App closed');
    return compareAndWrite(expected, next);
  };
  let failed = false;
  try { await env.sync(); } catch { failed = true; }
  env.server.transport = transport;
  env.store.compareAndWrite = compareAndWrite;
  const plan = (await env.store.read()).webdav.plan;
  const capture = plan?.writes.find(({ file, target }) =>
    file === 'inbox.txt' && target.includes('New thing') && target === env.server.files[file].text);
  let journal = await env.sync();
  if (journal.pending.length) journal = await env.sync();
  return { failed, requests, journalWrites, journal, capture, files: Object.fromEntries(collectionFiles.map((file) => [file, env.server.files[file]?.text])) };
}

const interruptions = {
  'a move between lists': (env) => save(env.store, move),
  'a capture and an edit in another list': async (env) => {
    await save(env.store, (snapshot) => ({ ...snapshot, collection: captureInInbox(snapshot.collection, 'New thing', day) }));
    await save(env.store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection,
      'todo.txt': snapshot.collection['todo.txt'].replace('Existing', 'Existing renamed') } }));
  },
  'a move, then an unrelated server capture': async (env) => {
    await save(env.store, move);
    env.server.write('inbox.txt', env.server.files['inbox.txt'].text + 'From phone id:p1\n');
  },
};

for (const [name, prepare] of Object.entries(interruptions)) {
  test(`BF-33: ${name} survives an interruption at every request and journal write`, async () => {
    const clean = await interruptedScenario(prepare);
    assert.equal(clean.journal.pending.length, 0);
    assert.equal(clean.journal.webdav.conflict, undefined);
    const faults = [
      ...Array.from({ length: clean.requests }, (_, at) => [{ kind: 'before', at }, { kind: 'after', at }]).flat(),
      ...Array.from({ length: clean.journalWrites }, (_, at) => ({ kind: 'journal', at })),
    ];
    assert.ok(faults.length > 4);
    for (const fault of faults) {
      const run = await interruptedScenario(prepare, fault);
      const label = `${fault.kind} #${fault.at}`;
      assert.ok(run.failed, label);
      assert.deepEqual(run.files, clean.files, label);
      if (run.capture) {
        assert.equal(run.journal.pending.length, 1, label);
        assert.equal(run.journal.webdav.conflict.local, run.capture.target, label);
      } else {
        assert.equal(run.journal.pending.length, 0, label);
        assert.equal(run.journal.webdav.conflict, undefined, label);
      }
      assert.deepEqual(run.journal.snapshot.collection, clean.journal.snapshot.collection, label);
    }
  });
}

test('BF-41: a lost response to an ID move source write is confirmed, unless the ID also appears elsewhere', async () => {
  for (const elsewhere of [false, true]) {
    const { store, server, open, sync } = setup({ 'inbox.txt': day + ' Item id:q7\n' });
    await open();
    await save(store, move);
    const transport = async (request) => {
      const response = await server.transport(request);
      if (request.method === 'PUT' && request.file === 'inbox.txt') {
        // Another client also filed the same record in Someday before this device could retry.
        if (elsewhere) server.write('somedaymaybe.txt', day + ' Item id:q7\n');
        throw new Error('response lost');
      }
      return response;
    };
    await assert.rejects(() => syncCollection(store, transport), /response lost/);
    const sent = [...server.writes];
    const recovered = await sync();
    assert.deepEqual(server.writes, sent);
    if (elsewhere) {
      assert.equal(recovered.webdav.conflict.uncertainMove, true);
      assert.equal(recovered.pending.length, 1);
    } else {
      assert.equal(recovered.webdav.conflict, undefined);
      assert.equal(recovered.pending.length, 0);
      assert.equal(server.files['todo.txt'].text, day + ' Item id:q7');
    }
  }
});

test('a list deleted outside the app is recreated empty with a notice naming dependent items', async () => {
  const { store, server, sync, open } = setup({
    'somedaymaybe.txt': 'Learn piano id:pi\n', 'todo.txt': 'Buy keyboard after:pi\nOther\n',
  });
  await open();
  delete server.files['somedaymaybe.txt'];
  const synced = await sync();
  assert.equal(synced.webdav.conflict, undefined);
  assert.equal(server.files['somedaymaybe.txt'].text, '');
  assert.equal(synced.snapshot.collection['somedaymaybe.txt'], '');
  assert.equal(synced.webdav.notices.length, 1);
  assert.match(synced.webdav.notices[0], /somedaymaybe\.txt\) was deleted outside PlainDo.*new empty/u);
  assert.match(synced.webdav.notices[0], /“Buy keyboard”/u);
  // Later syncs do not repeat the notice.
  assert.equal((await sync()).webdav.notices.length, 1);
});

test('BF-42: a missing folder or several missing lists stop the sync and change nothing', async () => {
  const { store, server, sync, open } = setup({ 'todo.txt': 'Call Tom id:aaaaaa\n', 'projects.txt': '+kitchen id:bbbbbb\n' });
  await open();
  const before = await store.read();
  for (const file of Object.keys(server.files)) delete server.files[file];
  await assert.rejects(sync(), /9 lists are missing from the lists folder.*changed nothing/u);
  assert.deepEqual(Object.keys(server.files), []);
  assert.deepEqual((await store.read()).snapshot.collection, before.snapshot.collection);

  // One missing list in a folder that is gone (the server answers 404 to PROPFIND) also stops.
  const single = setup({ 'todo.txt': 'Call Tom\n' });
  await single.open();
  delete single.server.files['inbox.txt'];
  await assert.rejects(syncCollection(single.store, (request) => request.method === 'PROPFIND'
    ? Promise.resolve({ status: 404 }) : single.server.transport(request)),
  /inbox\.txt is missing.*folder itself could not be found/u);
  assert.equal(single.server.files['inbox.txt'], undefined);
});

test('keeps the WebDAV connection failure when a list is missing and the folder check is interrupted', async () => {
  const { store, server, sync, open } = setup();
  await open();
  const before = await store.read();
  delete server.files['inbox.txt'];
  const offline = new Error('The WebDAV server is unreachable.');
  server.intercept = (request) => { if (request.method === 'PROPFIND') throw offline; };
  await assert.rejects(sync(), (error) => error === offline);
  assert.deepEqual(server.writes, []);
  assert.deepEqual(await store.read(), before);
});

test('BF-42: missing lists stop the sync before a pending change is sent, also when a missing list has the change', async () => {
  for (const gone of [['inbox.txt', 'reference.txt'], ['todo.txt', 'reference.txt']]) {
    const { store, server, sync, open } = setup({ 'todo.txt': 'Call Tom\n' });
    await open();
    await save(store, (snapshot) => ({ ...snapshot, collection: { ...snapshot.collection, 'todo.txt': 'Call Tom\nBuy milk\n' } }));
    for (const file of gone) delete server.files[file];
    await assert.rejects(sync(), /2 lists are missing from the lists folder.*changed nothing/u);
    assert.deepEqual(server.writes, []);
    assert.equal((await store.read()).pending.length, 1);
  }
});

test('first connection refuses a collection with errors and writes the report next to the lists', async () => {
  const { server } = setup({
    'todo.txt': 'One id:a\nTwo id:a\nPay due:2026-02-30\nWait after:ghost\n',
  });
  const writes = [];
  const transport = async (request) => {
    if (request.file === 'plaindo-import-errors.txt') {
      if (request.method === 'GET') return { status: 404 };
      writes.push(request);
      return { status: 201 };
    }
    return server.transport(request);
  };
  await assert.rejects(() => inspectCollection(transport), /did not import this collection: 3 problems in todo\.txt.*plaindo-import-errors\.txt/u);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].create, true);
  assert.match(writes[0].body, /ERROR line 1: The ID a is used by more than one record/u);
  assert.match(writes[0].body, /ERROR line 3: due:2026-02-30 is not a real date/u);
  assert.match(writes[0].body, /WARNING line 4: `ghost` is not a valid prerequisite ID/u);
  assert.deepEqual(server.writes, []);
  // Only warnings: the import goes ahead and nothing is written.
  const fine = setup({ 'todo.txt': 'Wait after:ghost\nCall after:t999\nSchedule after:\n' });
  const inspection = await inspectCollection(fine.server.transport);
  assert.deepEqual(inspection.warnings.map(({ problem }) => problem), [
    '`ghost` is not a valid prerequisite ID. Correct or remove `after:ghost` to clear this blocker.',
    'Prerequisite `t999` was not found in the collection. This prerequisite does not block the action.',
    '`after:` contains an empty prerequisite ID. Correct or remove it to clear this blocker.',
  ]);
  assert.deepEqual(fine.server.writes, []);
  assert.deepEqual(checkCollection({}, ['inbox.txt'])[0].file, 'inbox.txt');
});

test('WebDAV opens readable records with diagnostics and preserves bytes until an explicit repair', async () => {
  const first = '2026-02-30 Pay due:2026-02-30 id:t1';
  const second = 'Leave this alone id:t1';
  const original = `\uFEFF${first}\r\n${second}\n`;
  const { server, store, sync } = setup({ 'todo.txt': original });
  const inspection = await inspectCollection(server.transport, { allowRecordProblems: true });
  assert.equal(inspection.warnings.filter(({ line }) => line === 1).length, 3);
  assert.equal(inspection.warnings.filter(({ line }) => line === 2).length, 1);
  const files = await initializeCollection(server.transport, inspection, false);
  await openDavJournal(store, account, files);
  assert.equal((await store.read()).snapshot.collection['todo.txt'], original);
  assert.deepEqual(server.writes, []);

  const updated = '2026-02-28 Pay due:2026-02-28 id:t2';
  await save(store, (snapshot) => ({ ...snapshot, collection: saveRecord(snapshot.collection, {
    destination: 'todo.txt', source: readRecords(snapshot.collection).find(({ raw }) => raw === first), raw: updated,
  }) }));
  await sync();
  assert.equal(server.files['todo.txt'].text, `\uFEFF${updated}\r\n${second}\n`);
  assert.deepEqual(server.writes, ['todo.txt']);
  assert.deepEqual(checkCollection((await store.read()).snapshot.collection), []);
});

test('WebDAV import names a file that is not valid UTF-8 and does not treat it as missing', async () => {
  const { server } = setup();
  const reports = [];
  const transport = async (request) => {
    if (request.file === 'inbox.txt' && request.method === 'GET') return { status: 200, etag: '"x"', malformed: true };
    if (request.file === 'plaindo-import-errors.txt') {
      if (request.method === 'GET') return { status: 200, text: 'old', etag: '"r1"' };
      reports.push(request);
      return { status: 204 };
    }
    return server.transport(request);
  };
  await assert.rejects(() => inspectCollection(transport, { allowRecordProblems: true }), /Could not read inbox\.txt as UTF-8/u);
  assert.equal(reports[0].etag, '"r1"');
  assert.match(reports[0].body, /inbox\.txt\n  ERROR: The file is not valid UTF-8 text/u);
});

test('a failed WebDAV read names its list and retains the last confirmed snapshot until refresh succeeds', async () => {
  const { store, server, sync, open } = setup({ 'todo.txt': 'Confirmed\n' });
  await open();
  server.write('todo.txt', 'Changed externally\n');
  const transport = (request) => request.method === 'GET' && request.file === 'waitingfor.txt'
    ? Promise.resolve({ status: 503 }) : server.transport(request);
  await assert.rejects(inspectCollection(transport, { allowRecordProblems: true }), /Could not read waitingfor\.txt.*503/u);
  await assert.rejects(syncCollection(store, transport), /Could not read waitingfor\.txt.*503/u);
  assert.equal((await store.read()).snapshot.collection['todo.txt'], 'Confirmed\n');
  assert.deepEqual(server.writes, []);
  await sync();
  assert.equal((await store.read()).snapshot.collection['todo.txt'], 'Changed externally\n');
});

test('a failed list read leaves an absent prerequisite unconfirmed until a complete refresh', async () => {
  const { open, store, server } = setup({ 'todo.txt': 'Independent\nDependent after:t88\n' });
  await open();
  const confirmed = (await store.read()).snapshot.collection;
  const criteria = (collection, file) => actionViews(readRecords(collection), day, file ? { unconfirmedLists: [file] } : undefined);
  assert.equal(criteria(confirmed).next.length, 2);

  const transport = (request) => request.method === 'GET' && request.file === 'waitingfor.txt'
    ? Promise.resolve({ status: 200, etag: '"unreadable"', malformed: true }) : server.transport(request);
  let unreadable;
  await assert.rejects(syncCollection(store, transport), (error) => {
    assert.ok(error instanceof CollectionListReadError);
    unreadable = error.file;
    return error.file === 'waitingfor.txt';
  });
  const retained = (await store.read()).snapshot.collection;
  assert.deepEqual(retained, confirmed);
  const waiting = criteria(retained, unreadable);
  assert.equal(waiting.next.length, 1);
  assert.equal(waiting.all[1].reason, 'Unconfirmed prerequisite: t88');
  assert.deepEqual(waiting.all[1].missingPrerequisites, []);
  assert.deepEqual(checkCollection(retained, [], { confirmMissingReferences: false }), []);
  assert.throws(() => closeRecord(retained, waiting.all[1], {
    outcome: 'completed', date: day, unconfirmedLists: [unreadable],
  }), /Unconfirmed prerequisite: t88/u);
  assert.deepEqual(server.writes, []);

  server.write('waitingfor.txt', 'Responsible party id:t88\n');
  await syncCollection(store, server.transport, undefined, undefined, () => { unreadable = undefined; });
  const refreshed = criteria((await store.read()).snapshot.collection, unreadable);
  assert.equal(unreadable, undefined);
  assert.equal(refreshed.next.length, 1);
  assert.match(refreshed.all[1].reason, /Blocked by “Responsible party”/u);
});

test('desktop restart preserves an external edit between the two writes of a move', async () => {
  const original = 'Original file:files/note.txt id:a\r\n';
  const external = original.replace('Original', 'Outside');
  const opaque = 'unknown::value\r\n\r\n';
  const { store, server, sync, open } = setup({ 'inbox.txt': original, 'todo.txt': opaque });
  server.transport.localFolder = true;
  await open();
  const local = await save(store, move);
  server.intercept = ({ method, file }) => {
    if (method === 'PUT' && file === 'inbox.txt') {
      server.write(file, external);
      throw new Error('interrupted');
    }
  };
  await assert.rejects(sync, /interrupted/);
  const reopened = await store.read();
  assert.equal(reopened.pending.length, 1);
  assert.equal(reopened.snapshot.collection['todo.txt'], local.snapshot.collection['todo.txt']);
  server.intercept = () => {};
  await sync();
  await sync();
  assert.equal(server.files['inbox.txt'].text, external);
  assert.equal(server.files['todo.txt'].text, local.snapshot.collection['todo.txt']);
  assert.ok(server.files['todo.txt'].text.includes(opaque));
  assert.match(server.files['todo.txt'].text, /Original file:files\/note.txt/);
  assert.deepEqual(server.writes, ['todo.txt']);
});
