// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { downloadUpdate, editingNow, finishedUpdate, installState, installUpdate } from '../src/platform/appInstall.ts';

const data = new Map();
const calls = [];
let answer = async () => null;
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
} });
globalThis.window = { __TAURI_INTERNALS__: {
  transformCallback: () => 1, invoke: async (command, args) => { calls.push(command); return answer(args); },
} };

test('a download reports progress, then waits for the user', async () => {
  answer = async ({ version, progress }) => {
    assert.equal(version, '9.0.0');
    progress.onmessage(45);
    assert.deepEqual([installState().step, installState().percent], ['downloading', 45]);
  };
  await downloadUpdate('9.0.0');
  assert.equal(installState().step, 'ready');
  assert.deepEqual(calls, ['download_update']);
});

test('an open edit stops the restart before anything closes', async () => {
  calls.length = 0;
  await installUpdate(true);
  assert.deepEqual(calls, []);
  assert.deepEqual([installState().step, installState().note], ['ready', 'Save or close your edit first']);
  // Quick Capture is another window, so only the native side sees it.
  answer = async () => { throw 'editing'; };
  await installUpdate(false);
  assert.deepEqual([installState().step, installState().note], ['ready', 'Save or close your edit first']);
  answer = async () => { throw 'failed'; };
  await installUpdate(false);
  assert.deepEqual([installState().step, installState().note], ['ready', 'The update could not start']);
});

test('a failed download can be tried again, and a release without a signed package offers the download page', async () => {
  answer = async () => { throw 'failed'; };
  await downloadUpdate('9.0.0');
  assert.deepEqual([installState().step, installState().installs, installState().note], ['available', undefined, 'The update could not be downloaded']);
  answer = async () => { throw 'manual'; };
  await downloadUpdate('9.0.0');
  assert.deepEqual([installState().step, installState().installs, installState().note], ['available', false, '']);
});

test('a location that became read-only after download falls back to the release page', async () => {
  answer = async () => undefined;
  await downloadUpdate('9.0.0');
  assert.equal(installState().step, 'ready');
  answer = async () => { throw 'manual'; };
  await installUpdate(false);
  assert.deepEqual([installState().step, installState().installs, installState().note], ['available', false, '']);
});

test('the AppImage blocks new input until the restart succeeds or fails', async t => {
  window.__PLAINDO_APPIMAGE__ = true;
  globalThis.document = { body: { inert: false } };
  t.after(() => { delete window.__PLAINDO_APPIMAGE__; delete globalThis.document; });
  let blocked;
  answer = async () => { blocked = document.body.inert; throw 'editing'; };
  await installUpdate(false);
  assert.equal(blocked, true);
  assert.equal(document.body.inert, false);
});

test('only a visible form with input counts as an edit', () => {
  const form = (search, visible) => ({ matches: () => search, getClientRects: () => visible ? [1] : [] });
  const root = (...forms) => ({ querySelectorAll: () => forms });
  assert.equal(editingNow(root()), false);
  assert.equal(editingNow(root(form(true, true), form(false, false))), false);
  assert.equal(editingNow(root(form(false, true))), true);
});

test('the finished update shows once, and not on the first start', () => {
  assert.equal(finishedUpdate('0.1.29'), null);
  assert.equal(finishedUpdate('0.1.29'), null);
  assert.equal(finishedUpdate('0.1.30'), '0.1.30');
  assert.equal(finishedUpdate('0.1.30'), null);
});

test('the App carries a public update key and refuses packages signed for another version', () => {
  const { plugins: { updater } } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const [comment, key] = Buffer.from(updater.pubkey, 'base64').toString('utf8').trim().split('\n');
  assert.match(comment, /minisign public key/);
  // Algorithm, key number and the 32-byte public key. A private key is longer.
  assert.equal(Buffer.from(key, 'base64').length, 42);
  assert.equal(updater.requireSignedVersion, true);
});
