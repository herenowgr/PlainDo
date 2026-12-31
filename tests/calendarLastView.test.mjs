// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCalendarView, saveCalendarView } from '../src/calendar/lastView.ts';

test('Calendar remembers the last chosen view and ignores anything else', (t) => {
  const values = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage);
  assert.equal(readCalendarView(), undefined);
  saveCalendarView('week');
  assert.equal(readCalendarView(), 'week');
  values.set('plaindo.calendarView', 'year');
  assert.equal(readCalendarView(), undefined);
});

test('Calendar still opens when storage is unavailable', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage);
  assert.equal(readCalendarView(), undefined);
  assert.doesNotThrow(() => saveCalendarView('month'));
});
