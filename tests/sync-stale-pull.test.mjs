import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { syncCollection } from '../src/sync/webdav/sync.ts';

test('an older pull cannot overwrite a newer committed pull', async () => {
  const account = { endpoint: 'https://test.invalid/gtd/', username: 'test' };
  const file = 'todo.txt';
  const remote = Object.fromEntries(collectionFiles.map((name) => [name, { text: '', etag: '"0"' }]));
  remote[file] = { text: 'Version A', etag: '"a"' };
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let head;
  let hold = true;
  const store = {
    read: async () => decodeJournal(structuredClone(head ?? null)),
    async compareAndWrite(expected, next) {
      if (hold && next.webdav?.files[file].text === 'Version B') {
        hold = false;
        paused.resolve();
        await resume.promise;
      }
      if ((head?.revision ?? null) !== expected) return { saved: false, current: await this.read() };
      head = structuredClone(next);
      return { saved: true, current: await this.read() };
    },
  };
  const transport = async ({ method, file, etag }) => {
    if (method === 'PROPFIND') return { status: 207, collection: true };
    assert.equal(method, 'GET');
    return etag === remote[file].etag ? { status: 304 } : { status: 200, ...remote[file] };
  };
  await openDavJournal(store, account, remote);
  remote[file] = { text: 'Version B', etag: '"b"' };
  const older = syncCollection(store, transport);
  await (hold ? Promise.race([paused.promise, older.then(() => assert.fail('pull never reached the pause'))]) : older);
  remote[file] = { text: 'Version C', etag: '"c"' };
  try {
    assert.equal((await syncCollection(store, transport)).snapshot.collection[file], 'Version C');
  } finally {
    resume.resolve();
    await older;
  }
  assert.equal(remote[file].text, 'Version C');
  const current = await store.read();
  assert.deepEqual([current.webdav.files[file].text, current.snapshot.collection[file]], ['Version C', 'Version C']);
});
