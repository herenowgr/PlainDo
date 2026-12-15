// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';

const calls = [];
globalThis.window ??= globalThis;
globalThis.__TAURI_INTERNALS__ = { invoke: async (command, args) => { calls.push({ command, ...args.payload }); return { status: 200 }; },
  transformCallback: () => 0 };
const { davTransport } = await import('../src/platform/webdav.ts');
const { folderTransport } = await import('../src/platform/localFolder.ts');

test('list requests name the collection of the saved lists, so the native layer can refuse another connection', async () => {
  const account = { endpoint: 'https://dav.example.test/lists/', username: 'tom' };
  await davTransport(false, account)({ method: 'GET', file: 'todo.txt' });
  await folderTransport(undefined, { endpoint: 'content://tree/lists', username: '' })({ method: 'GET', file: 'todo.txt' });
  await davTransport(true)({ method: 'PROPFIND' });
  assert.deepEqual(calls.map(({ action, expected, expectedUser }) => [action, expected, expectedUser]), [
    ['request', account.endpoint, 'tom'],
    ['folder_request', 'content://tree/lists', undefined],
    ['request', undefined, undefined],
  ]);
});
