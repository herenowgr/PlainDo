// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { pickFolder, saveFolder } from '../src/platform/localFolder.ts';
import { savedCalDavAccounts } from '../src/platform/caldav.ts';

test('folder cancellation, denial and unavailable storage stay distinct', async (t) => {
  const calls = [];
  t.after(() => { delete globalThis.window; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke(command, { payload }) {
    calls.push([command, payload]);
    if (calls.length === 1) return {};
    if (calls.length === 2) throw { message: 'Access denied' };
    throw 'unavailable';
  } } };
  assert.equal(await pickFolder(), null);
  await assert.rejects(saveFolder('content://collection'), /Access denied/);
  await assert.rejects(pickFolder(), /folder on this device could not be opened/);
  assert.deepEqual(calls, [
    ['webdav_native', { action: 'folder_pick' }],
    ['webdav_native', { action: 'folder_save', url: 'content://collection' }],
    ['webdav_native', { action: 'folder_pick' }],
  ]);
});

test('a saved calendar without a user name cannot be used for sync', async (t) => {
  t.after(() => { delete globalThis.window; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke(command, args) {
    assert.equal(command, 'caldav_native');
    assert.deepEqual(args, { payload: { action: 'list' } });
    return { accounts: [{ id: 'one', endpoint: 'https://example.test/', revision: '1', settings: { calendars: [] } }] };
  } } };
  await assert.rejects(savedCalDavAccounts(), /saved calendar account could not be opened/);
});
