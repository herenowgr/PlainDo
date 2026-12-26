// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { isPastEvent } from '../src/calendar/pastEvents.ts';

const now = new Date(2026, 11, 11, 13, 45);
const timed = (date, endTime, endDate = date) => ({ allDay: false, lastDate: endDate, endDate, endTime });

test('a timed event is past from the minute it ends', () => {
  assert.equal(isPastEvent(timed('2026-12-11', '13:45'), now), true);
  assert.equal(isPastEvent(timed('2026-12-11', '13:46'), now), false);
  assert.equal(isPastEvent(timed('2026-12-10', '23:00'), now), true);
  assert.equal(isPastEvent(timed('2026-12-12', '08:00'), now), false);
});

test('an event that ends after midnight stays current until then', () => {
  assert.equal(isPastEvent(timed('2026-12-10', '14:00', '2026-12-11'), now), false);
  assert.equal(isPastEvent(timed('2026-12-10', '01:00', '2026-12-11'), now), true);
});

test('an all-day event is past after its last day', () => {
  const allDay = (lastDate) => ({ allDay: true, lastDate, endDate: lastDate, endTime: '00:00' });
  assert.equal(isPastEvent(allDay('2026-12-11'), now), false);
  assert.equal(isPastEvent(allDay('2026-12-10'), now), true);
});
