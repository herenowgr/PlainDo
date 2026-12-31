// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection } from '@plaindo/gtdtxt-core/models/collection';
import { connectFolder, inspectDestination, matchingAccess, openDestination, readInitialStorage, replaceWindowsFolder, saveSetupAccess, switchSavedStorage, verifyDavReconnect, verifyFolderReconnect } from '../src/application/storageSetup.ts';
import { writeStorageMode } from '../src/platform/storageMode.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { advanceJournal } from '../src/repository/localJournal.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { storageErrorMessage } from '../src/features/webdav/storageErrorMessage.ts';

test('opening a local journal never labels a native failure as a WebDAV connection problem', () => {
  assert.equal(storageErrorMessage('native failure', 'folder'), 'The local collection could not be opened.');
  assert.equal(storageErrorMessage(new Error('Choose a folder.'), 'folder'), 'Choose a folder.');
  assert.equal(storageErrorMessage('native failure', 'webdav'), 'The WebDAV connection could not be opened.');
});

const oldAccount = { endpoint: 'https://example.test/old/', username: 'demo' };
const newAccount = { endpoint: 'https://example.test/new/', username: 'demo' };
const oldLists = { ...emptyCollection(), 'inbox.txt': 'Old reminder\n' };
const newLists = { ...emptyCollection(), 'inbox.txt': 'New reminder\n', 'todo.txt': 'New action\n' };
const view = { id: 'home', name: 'At home', pinned: false, icon: 'list', color: 'blue', filters: { contexts: ['home'] } };
const source = { collection: newLists, views: { base: [view], items: [view] }, contexts: ['home'] };
const filesFor = (lists) => Object.fromEntries(collectionFiles.map(file => [file, { text: lists[file], etag: '"seed"' }]));

function storage(t) {
  let interrupt;
  const writes = [];
  const files = {};
  const write = (name) => {
    writes.push(name);
    if (name === interrupt) throw new Error('Interrupted');
  };
  const makeStore = () => {
    let journal = null;
    return {
      async read() { return structuredClone(journal); },
      async compareAndWrite(expected, next) {
        if ((journal?.revision ?? null) !== expected) return { saved: false, current: structuredClone(journal) };
        journal = structuredClone(next);
        write('journal');
        return { saved: true, current: structuredClone(journal) };
      },
    };
  };
  const oldStore = makeStore();
  const newStore = makeStore();
  let access = null;
  let mode = 'folder';
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: {
      getItem: () => mode,
      setItem: (_key, value) => { mode = value; write('mode'); },
    },
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else delete globalThis.window;
  });
  return {
    oldStore, newStore, writes, files,
    interruptAfter(name) { interrupt = name; },
    async saveAccess() { access = newAccount; write('access'); return access; },
    async restart() {
      const current = await readInitialStorage(newStore);
      const journal = current.mode === 'folder' ? await oldStore.read() : current.initialWebDav;
      return { journal, connected: matchingAccess(journal?.webdav?.account, current.mode === 'folder' ? oldAccount : access) };
    },
    async transport({ method, file, body, create }) {
      if (method === 'PROPFIND') return { status: 207, collection: true };
      if (method === 'GET') return files[file] ? { status: 200, ...files[file] } : { status: 404 };
      assert.equal(method, 'PUT');
      assert.equal(create, true);
      assert.equal(files[file], undefined);
      files[file] = { text: body, etag: '"created"' };
      write(file);
      return { status: 201 };
    },
  };
}

for (const step of [...collectionFiles, 'journal', 'access', 'mode']) {
  test(`restarting after the ${step} write keeps the selected lists intact and can finish the copy`, async (t) => {
    const disk = storage(t);
    await openDavJournal(disk.oldStore, oldAccount, filesFor(oldLists));
    async function setup() {
      const destination = await inspectDestination(newAccount, disk.transport, source);
      const next = await openDestination(disk.newStore, disk.transport, destination, source, false);
      await saveSetupAccess(next, null, disk.saveAccess, () => {});
      await writeStorageMode('webdav');
    }
    disk.interruptAfter(step);
    await assert.rejects(setup, /Interrupted/);
    const started = await disk.restart();
    assert.deepEqual(started.journal.snapshot.collection, step === 'mode' ? newLists : oldLists);
    assert.deepEqual(started.connected, step === 'mode' ? newAccount : oldAccount);

    disk.interruptAfter(undefined);
    await setup();
    await setup();
    const finished = await disk.restart();
    assert.deepEqual(finished.connected, newAccount);
    assert.deepEqual(finished.journal.snapshot.collection, newLists);
    assert.deepEqual(finished.journal.contexts.pending, ['home']);
    assert.deepEqual(finished.journal.views.items, [view]);
    assert.deepEqual(Object.fromEntries(collectionFiles.map(file => [file, disk.files[file].text])), newLists);
    assert.deepEqual(disk.writes.filter(name => collectionFiles.includes(name)), collectionFiles);
  });
}

for (const timing of ['before', 'during', 'after']) {
  test(`a save ${timing} the copy keeps the destination edit, views and contexts`, async (t) => {
    const { newStore, transport } = storage(t);
    const destination = await inspectDestination(newAccount, transport, source);
    const save = newStore.compareAndWrite;
    const existing = {
      views: { base: [], items: [{ ...view, id: 'work' }] },
      contexts: { saved: [], pending: ['work'] },
    };
    async function edit(journal) {
      const next = advanceJournal(journal, {
        contextIcons: { home: 'star' },
        ...(timing === 'before' && existing),
      });
      assert.ok((await save(journal.revision, next)).saved);
    }
    if (timing === 'before') await edit(await openDavJournal(newStore, newAccount, filesFor(newLists)));
    if (timing === 'during') {
      newStore.compareAndWrite = async (expected, next) => {
        const result = await save(expected, next);
        if (expected === null) await edit(result.current);
        return result;
      };
    }
    const opened = await openDestination(newStore, transport, destination, source, false);
    if (timing === 'after') await edit(opened);
    const saved = await newStore.read();
    assert.deepEqual(saved.contextIcons, { home: 'star' });
    assert.deepEqual(saved.views?.items, timing === 'before' ? existing.views.items : [view]);
    assert.deepEqual(saved.contexts?.pending, timing === 'before' ? ['work'] : ['home']);
  });
}

test('switching again after the destination journal was written opens the saved lists without old access', async (t) => {
  const disk = storage(t);
  const old = await openDavJournal(disk.oldStore, oldAccount, filesFor(oldLists));
  const destination = await inspectDestination(newAccount, disk.transport, source);
  disk.interruptAfter('journal');
  await assert.rejects(() => openDestination(disk.newStore, disk.transport, destination, source, false), /Interrupted/);
  const before = await disk.restart();
  assert.deepEqual(before.journal.snapshot.collection, oldLists);
  disk.interruptAfter(undefined);
  assert.deepEqual(await switchSavedStorage('folder', { folder: disk.oldStore, webdav: disk.newStore }, old), { mode: 'webdav' });
  const after = await disk.restart();
  assert.deepEqual(after.journal.snapshot.collection, newLists);
  assert.deepEqual(after.journal.views?.items, [view]);
  assert.deepEqual(after.journal.contexts?.pending, ['home']);
  assert.equal(after.connected, null);
  await saveSetupAccess(after.journal, after.journal, disk.saveAccess, assert.fail);
  assert.deepEqual((await disk.restart()).connected, newAccount);
});

test('replacing a collection exposes its new lists disconnected until access is saved', async (t) => {
  const disk = storage(t);
  const journal = await openDavJournal(disk.oldStore, oldAccount, filesFor(oldLists));
  const destination = await inspectDestination(newAccount, disk.transport, undefined);
  const next = await openDestination(disk.oldStore, disk.transport, destination, undefined, true);
  const restarted = await disk.restart();
  assert.equal(restarted.connected, null);
  assert.deepEqual(restarted.journal.snapshot.collection, emptyCollection());
  let stored;
  await assert.rejects(
    () => saveSetupAccess(next, journal, async () => { throw new Error('Access denied'); }, value => { stored = value; }),
    /Access denied/,
  );
  assert.equal(stored, next);
  assert.deepEqual(await saveSetupAccess(next, next, disk.saveAccess, assert.fail), newAccount);
  assert.deepEqual(matchingAccess((await disk.oldStore.read()).webdav.account, newAccount), newAccount);
});

const oldFolder = { endpoint: 'C:/example/old', username: '' };
const newFolder = { endpoint: 'C:/example/new', username: '' };
const folderLists = { ...emptyCollection(), 'inbox.txt': 'Folder reminder\n' };

test('a journal without an account cannot be reconnected to a newly selected folder', async (t) => {
  const disk = storage(t);
  const journal = { format: 1, revision: 0, token: crypto.randomUUID(), pending: [], snapshot: { collection: oldLists, undo: null } };
  await disk.oldStore.compareAndWrite(null, journal);
  Object.assign(disk.files, filesFor(folderLists));
  const destination = await inspectDestination(newFolder, disk.transport, undefined);
  window.__TAURI_INTERNALS__ = { invoke: async () => newFolder };
  await assert.rejects(() => connectFolder(disk.oldStore, newFolder, journal, destination, undefined, false, assert.fail),
    /saved WebDAV collection could not be opened/);
  assert.deepEqual(await disk.oldStore.read(), journal);
});

for (const step of [...collectionFiles.filter(file => file !== 'inbox.txt'), 'journal', 'access']) {
  test(`replacing a device folder can restart after the ${step} write`, async (t) => {
    const disk = storage(t);
    disk.files['inbox.txt'] = filesFor(folderLists)['inbox.txt'];
    await openDavJournal(disk.oldStore, oldFolder, filesFor(oldLists));
    let access = oldFolder;
    window.__TAURI_INTERNALS__ = {
      async invoke(_command, { payload }) {
        assert.equal(payload.url, newFolder.endpoint);
        if (payload.action === 'folder_request') return disk.transport(payload);
        assert.equal(payload.action, 'folder_save');
        access = newFolder;
        await disk.saveAccess();
        return newFolder;
      },
    };
    let stored;
    async function replace() {
      const destination = await inspectDestination(newFolder, disk.transport, undefined);
      return replaceWindowsFolder(disk.oldStore, destination, next => { stored = next; });
    }

    disk.interruptAfter(step);
    await assert.rejects(replace);
    const started = await disk.oldStore.read();
    const savedJournal = step === 'journal' || step === 'access';
    assert.deepEqual(started.snapshot.collection, savedJournal ? folderLists : oldLists);
    assert.deepEqual(matchingAccess(started.webdav.account, access), step === 'journal' ? null : access);
    assert.deepEqual(stored?.snapshot.collection, step === 'access' ? folderLists : undefined);

    disk.interruptAfter(undefined);
    await replace();
    await replace();
    const finished = await disk.oldStore.read();
    assert.deepEqual(finished.snapshot.collection, folderLists);
    assert.deepEqual(matchingAccess(finished.webdav.account, access), newFolder);
    assert.deepEqual(Object.fromEntries(collectionFiles.map(file => [file, disk.files[file].text])), folderLists);
    const fileWrites = disk.writes.filter(name => collectionFiles.includes(name));
    assert.deepEqual(fileWrites.sort(), collectionFiles.filter(file => file !== 'inbox.txt').sort());
  });
}


test('WebDAV reconnect confirms the same collection and refuses a different username or endpoint', async (t) => {
  const disk = storage(t);
  const journal = await openDavJournal(disk.oldStore, oldAccount, filesFor(oldLists));
  await verifyDavReconnect(journal, oldAccount, disk.transport);
  for (const wrong of [newAccount, { ...oldAccount, username: 'other' }]) {
    await assert.rejects(() => verifyDavReconnect(journal, wrong, assert.fail), /already saved/);
  }
  assert.deepEqual(disk.writes, ['journal']);
});

test('device folder reconnect refuses a different folder', () => {
  verifyFolderReconnect(oldAccount, oldAccount);
  assert.throws(() => verifyFolderReconnect(oldAccount, newAccount), /same folder as before/);
});
