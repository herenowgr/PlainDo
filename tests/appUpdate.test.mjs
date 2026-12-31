// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { automaticCheckDue, checkAppUpdate, checkAutomatically, parseUpdateResult, saveAutomaticUpdateCheck } from '../src/platform/appUpdate.ts';

const { version: installed } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const hour = 60 * 60 * 1000;
const day = 24 * hour;
const data = new Map();
const calls = [];
let answer = async () => null;
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
} });
globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command) => { calls.push(command); return answer(); } } };
const saved = () => parseUpdateResult(data.get('plaindo.updateResult') ?? null);

test('a saved result counts only for the version that made it', () => {
  const result = { installed, checkedAt: 5, version: '9.0.0' };
  assert.deepEqual(parseUpdateResult(JSON.stringify(result)), result);
  assert.equal(parseUpdateResult(JSON.stringify({ ...result, installed: '0.0.1' })), undefined);
  for (const text of [null, '', '{', 'null', '[]', JSON.stringify({ installed, checkedAt: 'x', version: null }), JSON.stringify({ installed, checkedAt: 5 })]) {
    assert.equal(parseUpdateResult(text), undefined, String(text));
  }
});

test('the automatic check is due once a day and only while it is on', () => {
  const result = { installed, checkedAt: 100 * day, version: null };
  assert.equal(automaticCheckDue(0, { automatic: true }, -Infinity), true);
  assert.equal(automaticCheckDue(101 * day - 1, { automatic: true, result }, -Infinity), false);
  assert.equal(automaticCheckDue(101 * day, { automatic: true, result }, -Infinity), true);
  assert.equal(automaticCheckDue(101 * day, { automatic: false, result }, -Infinity), false);
  // A clock that moved back must not stop the checks.
  assert.equal(automaticCheckDue(99 * day, { automatic: true, result }, -Infinity), true);
  assert.equal(automaticCheckDue(101 * day, { automatic: true, result }, 101 * day - 1), false);
});

test('automatic checks stay quiet without a connection, retry after an hour and keep the last result', async () => {
  let now = 1000 * day;
  answer = async () => '9.0.0';
  await checkAutomatically(now);
  assert.deepEqual(calls, ['check_app_update']);
  assert.equal(saved().version, '9.0.0');
  const updates = await import('../src/platform/appUpdate.ts');
  saveAutomaticUpdateCheck(false);
  assert.equal(updates.toolbarUpdateVersion(), undefined);
  saveAutomaticUpdateCheck(true);
  await checkAutomatically(now + hour);
  assert.equal(calls.length, 1);

  now += day;
  answer = async () => { throw new Error('offline'); };
  await checkAutomatically(now);
  await checkAutomatically(now + hour - 1);
  assert.equal(calls.length, 2);
  assert.equal(saved().version, '9.0.0');
  answer = async () => null;
  await checkAutomatically(now + hour);
  assert.equal(calls.length, 3);
  assert.equal(saved().version, null);
});

test('with the switch off only a requested check runs', async () => {
  const now = 2000 * day;
  saveAutomaticUpdateCheck(false);
  assert.equal(data.get('plaindo.updateCheck'), 'off');
  const before = calls.length;
  await checkAutomatically(now);
  assert.equal(calls.length, before);
  answer = async () => '9.1.0';
  assert.equal(await checkAppUpdate(now), '9.1.0');
  const updates = await import('../src/platform/appUpdate.ts');
  assert.equal(updates.toolbarUpdateVersion(), '9.1.0');
  answer = async () => { throw new Error('offline'); };
  await assert.rejects(checkAppUpdate(now));
  assert.equal(saved().version, '9.1.0');
  assert.equal(updates.toolbarUpdateVersion(), '9.1.0');
  saveAutomaticUpdateCheck(true);
});
