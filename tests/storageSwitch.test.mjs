// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { copyCollection, copyOf, destinationPlan, queueCopiedSettings } from '../src/application/storageSwitch.ts';
import { emptyCollection } from '../src/core/models/collection.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { inspectCollection } from '../src/sync/webdav/client.ts';
import { syncContexts } from '../src/sync/webdav/contexts.ts';
import { syncCustomViews } from '../src/sync/webdav/customViews.ts';
import { openDavJournal, syncCollection } from '../src/sync/webdav/sync.ts';

const account = { endpoint: 'content://com.android.externalstorage.documents/tree/primary%3AGTD', username: '' };

function destination(seed = {}, missing = collectionFiles) {
  let version = 0;
  const files = {};
  const writes = [];
  const write = (file, text) => { files[file] = { text, etag: `"${++version}"` }; };
  for (const file of collectionFiles) if (!missing.includes(file)) write(file, seed[file] ?? '');
  const server = {
    files, writes, write, fail: undefined,
    async transport({ method, file, etag, body, create }) {
      if (method === 'PROPFIND') return { status: 207, collection: true };
      if (method === 'MKCOL') return { status: 201 };
      const old = files[file];
      if (method === 'GET') return !old ? { status: 404 } : etag === old.etag ? { status: 304 } : { status: 200, ...old };
      if (server.fail === file) throw new Error('The folder could not be read or written.');
      if (create ? old : etag !== old?.etag || !etag) return { status: 412 };
      writes.push(file);
      write(file, body);
      return { status: create ? 201 : 204 };
    },
  };
  return server;
}

function memoryStore() {
  let head = null;
  return {
    read: async () => decodeJournal(JSON.parse(head)),
    async compareAndWrite(expected, next) {
      const current = decodeJournal(JSON.parse(head));
      if ((current?.revision ?? null) !== expected) return { saved: false, current };
      head = JSON.stringify(next);
      return { saved: true, current: decodeJournal(JSON.parse(head)) };
    },
  };
}

const lists = {
  ...emptyCollection(),
  'inbox.txt': 'Call the bank\n',
  'todo.txt': 'Buy paint @shopping +kitchen id:paint\nPaint the wall after:paint\n',
  'projects.txt': 'Kitchen renovation +kitchen\n',
};
const view = { id: 'shop', name: 'Shopping', pinned: false, icon: 'list', color: 'blue', filters: { contexts: ['shopping'] } };
const source = { collection: lists, views: { base: [view], items: [view] }, contexts: ['shopping', 'phone'] };

test('an empty destination receives the current lists, ids and relationships unchanged', async () => {
  const server = destination({ 'inbox.txt': '\n' }, collectionFiles.filter((file) => file !== 'inbox.txt'));
  const inspection = await inspectCollection(server.transport);
  assert.equal(destinationPlan(inspection, source), 'copy');
  const files = await copyCollection(server.transport, inspection, source);
  for (const file of collectionFiles) assert.equal(files[file].text, lists[file]);
  assert.equal(server.files['todo.txt'].text, lists['todo.txt']);
});

test('a destination with lists opens as it is and nothing is copied or merged', async () => {
  const server = destination({ 'todo.txt': 'Someone else\n' }, []);
  const inspection = await inspectCollection(server.transport);
  assert.equal(destinationPlan(inspection, source), 'open');
  await assert.rejects(() => copyCollection(server.transport, inspection, source), /already has lists/);
  assert.deepEqual(server.writes, []);
});

test('without lists to copy, a new destination only gets the missing files', async () => {
  const server = destination();
  const inspection = await inspectCollection(server.transport);
  assert.equal(destinationPlan(inspection, undefined), 'empty');
  assert.equal(destinationPlan(inspection, { collection: emptyCollection(), contexts: [] }), 'empty');
});

test('an interrupted copy resumes without treating its own files as existing lists', async () => {
  const server = destination();
  server.fail = 'projects.txt';
  const first = await inspectCollection(server.transport);
  await assert.rejects(() => copyCollection(server.transport, first, source));
  server.fail = undefined;
  const retry = await inspectCollection(server.transport);
  assert.equal(destinationPlan(retry, source), 'copy');
  const files = await copyCollection(server.transport, retry, source);
  assert.equal(files['projects.txt'].text, lists['projects.txt']);
  assert.equal(server.writes.filter((file) => file === 'inbox.txt').length, 1);
});

test('a file written elsewhere during the copy stops the copy and keeps that file', async () => {
  const server = destination({}, []);
  const inspection = await inspectCollection(server.transport);
  server.write('todo.txt', 'Edited in another app\n');
  await assert.rejects(() => copyCollection(server.transport, inspection, source), /changed while/);
  assert.equal(server.files['todo.txt'].text, 'Edited in another app\n');
});

test('copied views and saved contexts sync next to the copied lists', async () => {
  const server = destination();
  const store = memoryStore();
  const files = await copyCollection(server.transport, await inspectCollection(server.transport), source);
  const opened = await queueCopiedSettings(store, await openDavJournal(store, account, files), source);
  assert.deepEqual(opened.snapshot.collection, lists);
  assert.deepEqual(opened.pending, []);
  await syncCollection(store, server.transport);
  await syncCustomViews(store, server.transport);
  await syncContexts(store, server.transport);
  assert.deepEqual(JSON.parse(server.files['.gtd/views.json'].text).views, [view]);
  assert.match(server.files['contexts.txt'].text, /@shopping/);
  assert.match(server.files['contexts.txt'].text, /@phone/);
});

test('copyOf carries the lists, views and saved and pending contexts', () => {
  const journal = { snapshot: { collection: lists, undo: null }, views: { base: [], items: [view] }, contexts: { saved: ['a'], pending: ['b'] } };
  const copy = copyOf(journal);
  assert.equal(copy.collection, lists);
  assert.deepEqual(copy.contexts, ['a', 'b']);
  assert.deepEqual(copy.views.items, [view]);
});
