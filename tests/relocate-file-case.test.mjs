import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionFiles } from '../src/core/models/document.ts';
import { relocateDesktopFile } from '../src/features/desktop/relocateFile.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';

test('invalid move targets never stage a copy or block the next rename', async () => {
  let pending;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: {
      getItem: () => pending, setItem: (_, value) => { pending = value; }, removeItem: () => { pending = null; },
    },
  });
  const discarded = [];
  let copies = 0;
  const service = {
    destinationExists: async path => {
      if (path === 'files/CON') throw new Error('Invalid file or folder name.');
      if (path === 'files/locked') throw new Error('Folder is unavailable.');
      return false;
    },
    copy: async () => { copies++; return { file: { id: 'new' } }; },
    upload: async (id, path, recovering) => {
      assert.deepEqual([id, path, recovering], ['new', 'files/final.txt', false]);
      return 'collision';
    },
    discard: async id => { discarded.push(id); },
  };
  const from = 'files/start.txt';
  const move = destination => relocateDesktopFile({ endpoint: '/docs', source: from, destination, service });
  for (const path of ['files/a/../b', 'files//b', 'outside.txt', 'files/CON']) {
    await assert.rejects(move(path), /Choose a file path|Invalid file or folder name/);
    assert.ok(!pending);
    assert.equal(copies, 0);
  }
  const stale = { from, to: 'files/a/../b', id: 'old', copied: false };
  pending = JSON.stringify(stale);
  await move();
  assert.equal(pending, null);
  pending = JSON.stringify({ ...stale, id: 'old2' });
  await assert.rejects(move('files/final.txt'), /already exists/);
  assert.equal(pending, null);
  assert.deepEqual(discarded, ['old', 'old2', 'new']);
  pending = JSON.stringify({ ...stale, copied: true });
  await assert.rejects(move(), /Choose a file path/);
  assert.ok(pending);
  assert.equal(discarded.length, 3);
  pending = JSON.stringify({ ...stale, to: 'files/locked' });
  await assert.rejects(move(), /Folder is unavailable/);
  assert.ok(pending);
  assert.equal(discarded.length, 3);
  pending = JSON.stringify({ ...stale, to: 'files/CON' });
  await move();
  assert.equal(pending, null);
  assert.equal(discarded.length, 4);
});

for (const linux of [false, true]) test(linux
  ? 'Linux rename preserves case-sensitive roots and path origins'
  : 'rename rewrites links to the same Windows file', async () => {
  const account = { endpoint: linux ? '/tmp/Docs' : 'C:/review-fixture', username: '' };
  const path = 'plan.pdf';
  const remote = Object.fromEntries(collectionFiles.map((file) => [file, { text: '', etag: '"0"' }]));
  remote['todo.txt'].text = 'Review file:files/' + path;
  const other = 'Other path:/tmp/docs/files/plan.pdf plaindo-path-origin:1:linux:/tmp/docs/files/plan.pdf';
  const original = 'Original path:/tmp/Docs/files/plan.pdf plaindo-path-origin:1:linux:/tmp/Docs/files/plan.pdf';
  remote['reference.txt'].text = linux ? original + '\n' + other : 'Original path:C:/review-fixture/files/plan.pdf';
  const files = new Map([['files/plan.pdf', 'invented bytes']]);
  let head;
  const store = {
    read: async () => decodeJournal(structuredClone(head ?? null)),
    async compareAndWrite(expected, next) {
      if ((head?.revision ?? null) !== expected) return { saved: false, current: await this.read() };
      head = structuredClone(next);
      return { saved: true, current: await this.read() };
    },
  };
  const storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
  });
  let staged;
  globalThis.window = { __TAURI_INTERNALS__: { async invoke(_command, { payload }) {
    const { action, file, method, etag, body, from, to } = payload;
    if (action === 'folder_preflight') return;
    if (action === 'attachment_same_file') {
      assert.ok(files.has(payload.path.toLowerCase()));
      return from.toLowerCase() === payload.path.toLowerCase();
    }
    if (action === 'attachment_finish_move') {
      assert.equal(files.get(from.toLowerCase()), staged);
      assert.equal(files.get(to.toLowerCase()), staged);
      files.delete(from.toLowerCase());
      return;
    }
    assert.equal(action, 'folder_request');
    if (method === 'PROPFIND') return { status: 207, collection: true };
    const current = remote[file];
    if (method === 'GET') return etag === current.etag ? { status: 304 } : { status: 200, ...current };
    assert.equal(method, 'PUT');
    if (etag !== current.etag) return { status: 412 };
    remote[file] = { text: body, etag: '"1"' };
    return { status: 204, etag: '"1"' };
  } } };
  const service = {
    destinationExists: async path => files.has(path.toLowerCase()),
    async copy(source) {
      staged = files.get(source.toLowerCase());
      assert.equal(staged, 'invented bytes');
      return { file: { id: 'invented-stage' } };
    },
    async upload(_id, destination, _recovering, from) {
      assert.equal(from, linux ? 'files/plan.pdf' : 'files/Plan.pdf');
      files.set(destination.toLowerCase(), staged);
      return 'saved';
    },
    async discard() {},
  };
  await openDavJournal(store, account, remote);
  await relocateDesktopFile({
    endpoint: account.endpoint, source: linux ? 'files/plan.pdf' : 'files/Plan.pdf', destination: linux ? 'files/νέο όνομα.pdf' : 'files/Budget.pdf', store, service, receive() {},
  });
  if (linux) {
    assert.equal(files.get('files/νέο όνομα.pdf'), 'invented bytes');
    assert.equal(remote['reference.txt'].text, original.replaceAll('plan.pdf', 'νέο%20όνομα.pdf') + '\n' + other);
    return;
  }
  assert.equal(files.get('files/budget.pdf'), 'invented bytes');
  assert.equal(files.has('files/plan.pdf'), false);
  assert.equal(remote['todo.txt'].text, 'Review file:files/Budget.pdf');
  assert.equal(remote['reference.txt'].text, 'Original path:C:/review-fixture/files/Budget.pdf');
});

test('retry repairs a missing target and finishes a case-only rename without the source', async () => {
  const account = { endpoint: '/docs', username: '' };
  const from = 'files/name.txt';
  const to = 'files/Name.txt';
  const files = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"v"' }]));
  files['todo.txt'].text = 'Renamed file:' + to;
  let head;
  const store = {
    read: async () => head,
    compareAndWrite: async (_, next) => ({ saved: true, current: head = next }),
  };
  await openDavJournal(store, account, files);
  let operation = JSON.stringify({ from, to, id: 'staged', copied: true });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => operation, removeItem: () => { operation = null; } },
  });
  const calls = [];
  globalThis.window = { __TAURI_INTERNALS__: { async invoke(_command, { payload }) {
    if (payload.action === 'attachment_finish_move') { calls.push('finish'); return; }
    assert.equal(payload.action, 'folder_request');
    return payload.method === 'PROPFIND' ? { status: 207, collection: true } : { status: 304 };
  } } };
  let collision = true;
  const service = {
    upload: async (id, path, recovering) => {
      assert.deepEqual([id, path, recovering], ['staged', to, true]);
      calls.push('check');
      return collision ? 'collision' : 'saved';
    },
    discard: async () => { calls.push('discard'); },
  };
  const retry = () => relocateDesktopFile({ endpoint: account.endpoint, source: from, store, service, receive() {} });
  await assert.rejects(retry(), /Both files were kept/);
  assert.ok(operation);
  assert.deepEqual(calls, ['check']);
  collision = false;
  await retry();
  assert.equal(operation, null);
  assert.deepEqual(calls, ['check', 'check', 'finish', 'discard']);
});
