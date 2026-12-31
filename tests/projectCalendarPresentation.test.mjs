// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { orderProjectCalendarRows, projectCalendarMoment } from '../src/features/projects/projectCalendarPresentation.ts';

const now = Date.parse('2026-12-20T09:00:00Z');
const snapshot = (start, end, state = 'confirmed') => ({ start, end, state });
const row = (identity, current, saved = current) => ({ link: { identity, snapshot: saved }, current });

test('orders live Project–Calendar events by start before historic and unavailable links', () => {
  const later = row('later', snapshot('2026-12-24T10:30:00Z', '2026-12-24T11:00:00Z'));
  const finished = row('finished', snapshot('2026-12-20T08:30:00Z', '2026-12-20T09:00:00Z'));
  const unavailable = row('unavailable', undefined, snapshot('2026-12-20T09:10:00Z', '2026-12-20T10:00:00Z'));
  const first = row('first', snapshot('2026-12-22T10:30:00Z', '2026-12-22T11:00:00Z'));
  const cancelled = row('cancelled', snapshot('2026-12-20T09:30:00Z', '2026-12-20T10:00:00Z', 'cancelled'));
  const ongoing = row('ongoing', snapshot('2026-12-20T08:30:00Z', '2026-12-20T10:00:00Z'));
  const input = Object.freeze([later, finished, unavailable, first, cancelled, ongoing]);
  assert.deepEqual(orderProjectCalendarRows(input, now), [ongoing, first, later, finished, unavailable, cancelled]);
  assert.deepEqual(input, [later, finished, unavailable, first, cancelled, ongoing]);
});

test('orders all-day and floating events by their local start and preserves ties', () => {
  const localStart = projectCalendarMoment('2026-12-22').getTime();
  const timed = row('timed', snapshot('2026-12-22T09:00:00', '2026-12-22T10:00:00'));
  const first = row('first', snapshot('2026-12-22', '2026-12-23'));
  const sameStart = row('same-start', snapshot(new Date(localStart).toISOString(), new Date(localStart + 3600000).toISOString()));
  assert.deepEqual(orderProjectCalendarRows([timed, sameStart, first], localStart), [sameStart, first, timed]);
});

test('compares floating and UTC events across both clock changes in the display zone', () => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const floating = row('floating', snapshot('2026-03-08T03:30:00', '2026-03-08T04:00:00'));
    const earlier = row('earlier', snapshot('2026-03-08T07:15:00Z', '2026-03-08T08:00:00Z'));
    const allDay = row('all-day', snapshot('2026-03-08', '2026-03-09'));
    const sameStart = row('same-start', snapshot('2026-03-08T07:30:00Z', '2026-03-08T07:45:00Z'));
    assert.deepEqual(orderProjectCalendarRows([floating, earlier, allDay, sameStart], Date.parse('2026-03-08T05:00:00Z')),
      [allDay, earlier, floating, sameStart]);

    const later = row('later', snapshot('2026-11-01T06:00:00Z', '2026-11-01T06:30:00Z'));
    const between = row('between', snapshot('2026-11-01T05:45:00Z', '2026-11-01T06:15:00Z'));
    const ambiguous = row('ambiguous', snapshot('2026-11-01T01:30:00', '2026-11-01T02:30:00'));
    assert.deepEqual(orderProjectCalendarRows([later, between, ambiguous], Date.parse('2026-11-01T04:00:00Z')),
      [ambiguous, between, later]);
  } finally {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
});
