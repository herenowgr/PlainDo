// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';

const saved = new Map([['plaindo.weekStart', 'friday']]);
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
const { readWeekStart, saveWeekStart, startOfWeek, weekDayOrder } = await import('../src/calendar/weekStart.ts');

test('a week starts on Monday until another day is chosen', () => {
  assert.equal(readWeekStart(), 'monday');
  saveWeekStart('sunday');
  assert.equal(readWeekStart(), 'sunday');
  assert.equal(saved.get('plaindo.weekStart'), 'sunday');
});

test('the week of a date follows the chosen first day', () => {
  // 2026-12-23 is a Wednesday, 2026-12-27 a Sunday and 2026-12-26 a Saturday.
  assert.deepEqual(['monday', 'sunday', 'saturday'].map((first) => startOfWeek('2026-12-23', first)), ['2026-12-21', '2026-12-20', '2026-12-19']);
  assert.deepEqual(['monday', 'sunday', 'saturday'].map((first) => startOfWeek('2026-12-27', first)), ['2026-12-21', '2026-12-27', '2026-12-26']);
  assert.deepEqual(['monday', 'sunday', 'saturday'].map((first) => startOfWeek('2026-12-26', first)), ['2026-12-21', '2026-12-20', '2026-12-26']);
});

test('day choices follow the chosen first day', () => {
  assert.deepEqual(weekDayOrder('monday'), [1, 2, 3, 4, 5, 6, 0]);
  assert.deepEqual(weekDayOrder('sunday'), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(weekDayOrder('saturday'), [6, 0, 1, 2, 3, 4, 5]);
});
