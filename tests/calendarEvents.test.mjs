// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import ICAL from 'ical.js';
import { calendarOccurrences, collectCalendarFeed, editCalendarEvent, emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { changeCalendarEvent, createCalendarEvent } from '../src/sync/caldav/events.ts';

const calendar = 'https://test.invalid/demo/';
const resource = (data) => ({ calendar, url: calendar + 'series.ics', etag: '"v1"', data });
const draft = (date, overrides) => ({ ...emptyEventDraft(date, calendar), title: 'Συνάντηση', zone: 'Europe/Athens', ...overrides });

test('calendar reminders can fire at the start and before an occurrence beyond the notification horizon', async () => {
  const series = resource(newCalendarEvent(draft('2027-04-02', { start: '09:00', end: '10:00', alarm: '0,10,100800' }), 'alarms'));
  const [event] = calendarOccurrences(series, '2027-04-01', '2027-04-04');
  assert.deepEqual(event.reminders.map(({ at, minutes }) => [new Date(at).toISOString(), minutes]), [
    ['2027-04-02T06:00:00.000Z', 0], ['2027-04-02T05:50:00.000Z', 10], ['2027-01-22T06:00:00.000Z', 100800],
  ]);
  const feed = await collectCalendarFeed([series], '2027-01-01', '2027-03-01', new AbortController().signal, true);
  assert.equal(feed.events[0].reminders.length, 3);
  const changed = editCalendarEvent(event, 'series', { ...event.series, title: 'Changed' });
  assert.equal(calendarOccurrences(resource(changed), '2027-04-01', '2027-04-04')[0].draft.alarm, '0,10,100800');
});

test('calendar feed preserves recurring events and can abandon work when leaving a view', async () => {
  const series = resource(newCalendarEvent(draft('2026-03-27', { repeat: 'FREQ=DAILY', alarm: '15' }), 'series'));
  const from = '2027-03-27';
  const to = '2027-03-31';
  const controller = new AbortController();
  const feed = await collectCalendarFeed([resource('invalid'), series], from, to, controller.signal);
  assert.equal(feed.invalid, true);
  assert.deepEqual(feed.events.map(({ key, reminderAt }) => [key, reminderAt]),
    calendarOccurrences(series, from, to).map(({ key, reminderAt }) => [key, reminderAt]));

  const abandoned = collectCalendarFeed([series], from, to, controller.signal);
  controller.abort();
  assert.equal(await abandoned, undefined);
});

test('keeps dates for all-day events and the wall time of a recurring event across DST', () => {
  const allDay = resource(newCalendarEvent(draft('2027-03-27', { endDate: '2027-03-28', allDay: true }), 'allday'));
  const { date, lastDate, allDay: isAllDay } = calendarOccurrences(allDay, '2027-03-27', '2027-03-30')[0];
  assert.deepEqual({ date, lastDate, isAllDay }, { date: '2027-03-27', lastDate: '2027-03-28', isAllDay: true });
  assert.match(allDay.data, /DTEND;VALUE=DATE:20270329/u);

  const series = resource(newCalendarEvent(draft('2027-03-27', { repeat: 'FREQ=DAILY;COUNT=4' }), 'series'));
  assert.match(series.data, /BEGIN:VTIMEZONE/u);
  const days = calendarOccurrences(series, '2027-03-27', '2027-03-31');
  assert.deepEqual(days.map(({ draft: event }) => event.start), ['09:00', '09:00', '09:00', '09:00']);
  assert.deepEqual(days.map(({ recurrence }) => recurrence.toJSDate().toISOString().slice(0, 16)),
    ['2027-03-27T07:00', '2027-03-28T06:00', '2027-03-29T06:00', '2027-03-30T06:00']);
  assert.throws(() => newCalendarEvent(draft('2027-03-28', { start: '03:30', end: '05:30' }), 'gap'), /does not exist/u);
});

test('preserves the original occurrence identity when editing one date and excludes only a deleted occurrence', () => {
  const series = resource(newCalendarEvent(draft('2027-03-27', { repeat: 'FREQ=DAILY;COUNT=3' }), 'series'));
  const original = calendarOccurrences(series, '2027-03-27', '2027-04-04')[1];
  const changed = resource(editCalendarEvent(original, 'instance', {
    ...original.draft, title: 'New time', date: '2027-04-02', endDate: '2027-04-02', start: '13:00', end: '14:00',
  }));
  const moved = calendarOccurrences(changed, '2027-04-02', '2027-04-03')[0];
  assert.equal(moved.key, original.key);
  assert.equal(moved.title, 'New time');
  assert.deepEqual(calendarOccurrences(changed, '2027-03-27', '2027-03-30').map((event) => event.draft.date), ['2027-03-27', '2027-03-29']);

  const updated = resource(editCalendarEvent(moved, 'series', { ...moved.series, title: 'Updated series' }));
  assert.equal(calendarOccurrences(updated, '2027-03-27', '2027-03-28')[0].title, 'Updated series');
  assert.equal(calendarOccurrences(updated, '2027-04-02', '2027-04-03')[0].title, 'New time');
  const removed = resource(editCalendarEvent(moved, 'instance', null));
  assert.equal(calendarOccurrences(removed, '2027-04-02', '2027-04-03').length, 0);
  assert.match(removed.data, /EXDATE;TZID=Europe\/Athens:20270328T090000/u);
  assert.equal(editCalendarEvent(moved, 'series', null), null);
});

test('exports the local time and offset for a floating reminder', () => {
  const data = newCalendarEvent(draft('2027-04-02', { start: '09:00:15', zone: 'floating', alarm: '15' }), 'floating');
  const event = calendarOccurrences(resource(data), '2027-04-02', '2027-04-03')[0];
  assert.deepEqual(event.floatingReminder, { start: '2027-04-02T09:00:15', minutes: 15 });
});

test('retains reminders and imported scheduling metadata', () => {
  const data = newCalendarEvent(draft('2027-04-02', { location: 'Athens', notes: 'Line one\nLine two', alarm: '15' }), 'notes');
  const event = calendarOccurrences(resource(data), '2027-04-02', '2027-04-03')[0];
  assert.equal(event.draft.notes, 'Line one\nLine two');
  assert.equal(event.draft.alarm, '15');
  assert.equal(new Date(event.reminderAt).toISOString(), '2027-04-02T05:45:00.000Z');
  const root = new ICAL.Component(ICAL.parse(data));
  root.getFirstSubcomponent('vevent').addPropertyWithValue('organizer', 'mailto:owner@example.invalid');
  const personal = calendarOccurrences(resource(root.toString()), '2027-04-02', '2027-04-03')[0];
  assert.equal(personal.writable, true);
  const changed = editCalendarEvent(personal, 'series', { ...personal.series, title: 'Edited meeting' });
  assert.match(changed, /ORGANIZER:mailto:owner@example.invalid/u);
  assert.match(changed, /SUMMARY:Edited meeting/u);
  const missingVersion = calendarOccurrences({ ...resource(root.toString()), etag: undefined }, '2027-04-02', '2027-04-03')[0];
  assert.equal(missingVersion.editRestriction, 'version');
  root.getFirstSubcomponent('vevent').addPropertyWithValue('attendee', 'mailto:test@example.invalid');
  const imported = calendarOccurrences(resource(root.toString()), '2027-04-02', '2027-04-03')[0];
  assert.equal(imported.writable, false);
  assert.equal(imported.editRestriction, 'schedule');
  assert.throws(() => editCalendarEvent(imported, 'series', null), /read-only/u);
});

test('CalDAV creates conditionally, confirms a lost response by UID, and requires an ETag to change a resource', async () => {
  const data = newCalendarEvent(draft('2027-03-27'), 'stable');
  const requests = [];
  await createCalendarEvent(async (request) => {
    requests.push(request);
    if (request.method === 'PUT') throw new Error('lost response');
    return { status: 200, text: data };
  }, calendar, 'stable', data);
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [['PUT', calendar + 'stable.ics'], ['GET', calendar + 'stable.ics']]);
  assert.equal(requests[0].create, true);
  await assert.rejects(() => changeCalendarEvent(async () => ({ status: 412 }), resource(data), data), /changed on the server/u);
  await assert.rejects(() => changeCalendarEvent(async () => assert.fail('sent unsafe write'), { ...resource(data), etag: undefined }, null), /Refresh/u);
  await changeCalendarEvent(async ({ method, etag }) => { assert.equal(method, 'DELETE'); assert.equal(etag, '"v1"'); return { status: 204 }; }, resource(data), null);
});

test('preserves imported seconds for title-only edits to new and existing exceptions', () => {
  const data = newCalendarEvent(draft('2027-03-27', {
    start: '09:00:15', end: '10:00:30', repeat: 'FREQ=DAILY;COUNT=3',
  }), 'seconds');
  const occurrences = (source) => calendarOccurrences(resource(source), '2027-03-27', '2027-03-30');
  const second = occurrences(data)[1];
  const renamed = editCalendarEvent(second, 'instance', { ...second.draft, title: 'First edit' });
  assert.match(renamed, /DTSTART;TZID=Europe\/Athens:20270328T090015/u);
  assert.match(renamed, /DTEND;TZID=Europe\/Athens:20270328T100030/u);
  const updated = occurrences(renamed)[1];
  const edited = editCalendarEvent(updated, 'instance', { ...updated.draft, title: 'Second edit' });
  assert.match(edited, /DTSTART;TZID=Europe\/Athens:20270328T090015/u);
  assert.match(edited, /DTEND;TZID=Europe\/Athens:20270328T100030/u);
});

test('BF-43: switching a series between all-day and timed keeps UNTIL valid and the same last day', () => {
  const mk = (start, end, rule) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//t//EN', 'BEGIN:VEVENT', 'UID:s@t', 'DTSTAMP:20260101T000000Z',
    start, end, rule, 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const edit = (data, change) => {
    const [occurrence] = calendarOccurrences(resource(data), '2026-12-01', '2026-12-02');
    const out = editCalendarEvent(occurrence, 'series', { ...occurrence.series, ...change });
    const rule = out.split('\r\n').find((line) => line.startsWith('RRULE'));
    const dates = calendarOccurrences(resource(out), '2026-11-01', '2027-01-31').map(({ date }) => date);
    return { rule, count: dates.length, last: dates.at(-1) };
  };
  const timed = mk('DTSTART;TZID=Europe/Athens:20261201T090000', 'DTEND;TZID=Europe/Athens:20261201T100000', 'RRULE:FREQ=DAILY;UNTIL=20261210T070000Z');
  assert.deepEqual(edit(timed, { allDay: true }), { rule: 'RRULE:FREQ=DAILY;UNTIL=20261210', count: 10, last: '2026-12-10' });
  const allDay = mk('DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261202', 'RRULE:FREQ=DAILY;UNTIL=20261210');
  const back = edit(allDay, { allDay: false, start: '09:00', end: '10:00', zone: 'Europe/Athens' });
  assert.match(back.rule, /UNTIL=20261210T\d{6}Z/u);
  assert.equal(back.count, 10);
  assert.equal(back.last, '2026-12-10');
  // Other edits leave the rule exactly as it was.
  assert.equal(edit(timed, { title: 'y' }).rule, 'RRULE:FREQ=DAILY;UNTIL=20261210T070000Z');
});

test('BF-49: Windows zone names are understood and an unknown zone shows the written time read-only', () => {
  const mk = (zone) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//t//EN', 'BEGIN:VEVENT', 'UID:z@t', 'DTSTAMP:20260101T000000Z',
    `DTSTART;TZID=${zone}:20261201T090000`, `DTEND;TZID=${zone}:20261201T100000`, 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const [windows] = calendarOccurrences(resource(mk('GTB Standard Time')), '2026-11-30', '2026-12-03');
  const [athens] = calendarOccurrences(resource(mk('Europe/Athens')), '2026-11-30', '2026-12-03');
  assert.equal(windows.time, athens.time);
  assert.equal(windows.writable, true);
  const [unknown] = calendarOccurrences(resource(mk('Mystery Zone')), '2026-11-30', '2026-12-03');
  assert.equal(unknown.time, '09:00');
  assert.equal(unknown.writable, false);
  assert.equal(unknown.editRestriction, 'zone');
  // A zone the user picks in the editor must still be a known one.
  assert.throws(() => newCalendarEvent(draft('2026-12-01', { zone: 'Mystery Zone' }), 'x'), /Unknown event time zone/u);
});
