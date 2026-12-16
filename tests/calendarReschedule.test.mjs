// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarOccurrences, emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { rescheduleDraft } from '../src/calendar/reschedule.ts';

process.env.TZ = 'UTC';
const calendar = 'https://calendar.test/work/';
const startDate = '2026-12-16';
function event(fields) {
  const data = newCalendarEvent({ ...emptyEventDraft(startDate, calendar), title: 'Planning', ...fields }, 'fixture');
  return calendarOccurrences({ data, calendar, url: calendar + 'fixture.ics', etag: '"fixture"' }, startDate, '2026-12-22')[0];
}

test('dropping the middle of an all-day event shifts the entire span', () => {
  const source = event({ allDay: true, endDate: '2026-12-18' });
  const shifted = rescheduleDraft(source, '2026-12-17', '2026-12-20');
  assert.equal(shifted.date, '2026-12-19');
  assert.equal(shifted.endDate, '2026-12-21');
  assert.equal(shifted.allDay, true);
});

test('clock-grid drops use the displayed zone and preserve elapsed duration across midnight', () => {
  const source = event({ start: '22:30', endDate: '2026-12-17', end: '01:30', zone: 'Europe/Athens' });
  const shifted = rescheduleDraft(source, startDate, '2026-12-18', 22 * 60 + 15);
  assert.deepEqual([shifted.date, shifted.start, shifted.endDate, shifted.end],
    ['2026-12-19', '00:15', '2026-12-19', '03:15']);
  const dateOnly = rescheduleDraft(source, startDate, '2026-12-18');
  assert.deepEqual([dateOnly.date, dateOnly.start, dateOnly.endDate, dateOnly.end],
    ['2026-12-18', '22:30', '2026-12-19', '01:30']);
});
