// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';

const storage = new Map();
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
const { calendarStripKey, readHiddenStripCalendars, saveCalendarInStrip } = await import('../src/calendar/stripPreferences.ts');

test('calendar strip choices survive reload and keep separate accounts independent', async () => {
  const account = { endpoint: 'https://calendar.example.test/', username: 'test' };
  const calendar = account.endpoint + 'work/';
  const key = calendarStripKey(account, calendar);
  const other = calendarStripKey({ ...account, username: 'other' }, calendar);
  assert.equal(calendarStripKey({ ...account, endpoint: account.endpoint.slice(0, -1) }, calendar.slice(0, -1)), key);
  assert.deepEqual([...readHiddenStripCalendars()], []);
  saveCalendarInStrip(key, false);
  assert.deepEqual([...readHiddenStripCalendars()], [key]);
  assert.equal(readHiddenStripCalendars().has(other), false);
  const afterReload = await import('../src/calendar/stripPreferences.ts?reload');
  assert.deepEqual([...afterReload.readHiddenStripCalendars()], [key]);
  afterReload.saveCalendarInStrip(key, true);
  assert.deepEqual([...afterReload.readHiddenStripCalendars()], []);
  storage.set('plaindo.calendarStripHidden', '{invalid');
  const corrupt = await import('../src/calendar/stripPreferences.ts?corrupt');
  assert.deepEqual([...corrupt.readHiddenStripCalendars()], []);
});
