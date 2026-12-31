// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { aboveHours, layoutDay, monthRow, packDays } from '../src/calendar/layout.ts';

const days = ['07', '08', '09', '10', '11', '12', '13'].map((day) => `2026-12-${day}`);
const event = (title, date, lastDate = date, time = '', endTime = '', endDate = lastDate) =>
  ({ title, date, lastDate, time, endTime, endDate, allDay: !time });
const titles = (row) => row.map(({ bars, hidden }) => [...bars.map(({ event, lane }) => `${event.title}${lane}`), ...hidden ? [`+${hidden}`] : []].join(' '));

test('A day shows all its events when they fit, and counts the rest in its last line', () => {
  const four = ['a', 'b', 'c', 'd'].map((title, index) => event(title, days[4], days[4], `1${index}:00`, `1${index}:30`));
  assert.equal(titles(monthRow(four, days, 4))[4], 'a0 b1 c2 d3');
  assert.equal(titles(monthRow(four, days, 3))[4], 'a0 b1 +2');
  assert.equal(titles(monthRow(four, days, 1))[4], '+4');
  assert.deepEqual(titles(monthRow([], days, 3)), ['', '', '', '', '', '', '']);
});

test('An event of several days keeps one line above single events', () => {
  const row = monthRow([event('early', days[2], days[2], '07:00', '08:00'), event('trip', days[2], days[4])], days, 3);
  assert.deepEqual(titles(row), ['', '', 'trip0 early1', 'trip0', 'trip0', '', '']);
  assert.deepEqual(row.slice(2, 5).map(({ bars: [bar] }) => [bar.starts, bar.ends, bar.span]), [[true, false, 3], [false, false, 0], [false, true, 0]]);
});

test('A bar goes on into the next week, and its title returns after a day without room', () => {
  const row = monthRow([event('a', '2026-12-05', days[2]), event('b', '2026-12-06', '2026-12-20'), event('c', days[1]), event('d', days[1])], days, 2);
  assert.deepEqual(titles(row), ['b0 a1', 'b0 +3', 'b0 a1', 'b0', 'b0', 'b0', 'b0']);
  assert.deepEqual([row[0].bars[0].span, row[0].bars[1].span, row[2].bars[1].span, row[0].bars[0].starts, row[6].bars[0].ends], [7, 1, 1, false, false]);
});

test('Only all-day events and events of 24 hours or more leave the hours', () => {
  assert.equal(aboveHours(event('all day', days[0])), true);
  assert.equal(aboveHours(event('night train', days[0], days[1], '22:00', '07:00')), false);
  assert.equal(aboveHours(event('conference', days[0], days[2], '09:00', '17:00')), true);
  assert.equal(aboveHours(event('until midnight', days[0], days[0], '10:00', '00:00', days[1])), false);
});

test('Overlapping events stand side by side, and a short one keeps the height of its title', () => {
  const [group, later] = layoutDay([event('a', days[0], days[0], '10:00', '11:00'), event('b', days[0], days[0], '10:30', '10:35'),
    event('c', days[0], days[0], '12:00', '13:00')], days[0], 27);
  assert.deepEqual([group.lanes, group.slots.map(({ lane, start, end }) => [lane, start, end]), later.lanes], [2, [[0, 600, 660], [1, 630, 657]], 1]);
  assert.deepEqual(packDays([event('x', days[1], days[3]), event('y', days[2], days[4])], days).map(({ from, to, lane }) => [from, to, lane]), [[1, 3, 0], [2, 4, 1]]);
});
