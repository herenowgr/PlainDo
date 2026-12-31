// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { readWindowsReminderPreferences, saveWindowsReminderPreference } from '../src/features/desktop/windowsReminderPreferences.ts';

function fixture(value = null) {
  return {
    getItem: () => value,
    setItem: (_key, next) => { value = next; },
  };
}

test('Windows reminder preferences for counts and events default off and ignore corrupt or unsupported values', () => {
  const off = { actions: false, ticklers: false, calendar: false, tasks: true };
  assert.deepEqual(readWindowsReminderPreferences(fixture()), off);
  assert.deepEqual(readWindowsReminderPreferences(fixture('{')), off);
  assert.deepEqual(readWindowsReminderPreferences(fixture('{"actions":"true","calendar":1}')), off);
  assert.deepEqual(readWindowsReminderPreferences({ getItem() { throw new Error('unavailable'); } }), off);
});

test('Windows reminder preferences persist independently across reads', () => {
  const storage = fixture();
  saveWindowsReminderPreference(storage, 'actions', true);
  saveWindowsReminderPreference(storage, 'calendar', true);
  saveWindowsReminderPreference(storage, 'actions', false);
  saveWindowsReminderPreference(storage, 'ticklers', true);
  assert.deepEqual(readWindowsReminderPreferences(storage), { actions: false, ticklers: true, calendar: true, tasks: true });
  assert.deepEqual(readWindowsReminderPreferences(fixture()), { actions: false, ticklers: false, calendar: false, tasks: true });
});

test('Remind me on tasks stays on until it is turned off', () => {
  const storage = fixture('{"calendar":true}');
  assert.equal(readWindowsReminderPreferences(storage).tasks, true);
  saveWindowsReminderPreference(storage, 'tasks', false);
  assert.deepEqual(readWindowsReminderPreferences(storage), { actions: false, ticklers: false, calendar: true, tasks: false });
});

test('a failed Windows reminder save leaves the existing preferences intact', () => {
  const storage = {
    getItem: () => '{"calendar":true}',
    setItem() { throw new Error('unavailable'); },
  };
  assert.throws(() => saveWindowsReminderPreference(storage, 'actions', true), /unavailable/);
  assert.deepEqual(readWindowsReminderPreferences(storage), { actions: false, ticklers: false, calendar: true, tasks: true });
});
