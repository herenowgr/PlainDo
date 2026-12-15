// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { editCalendarEvent } from '../src/calendar/events.ts';
import { indexCalendarEvents, searchCalendarEvents } from '../src/calendar/search.ts';
import { emptyCalendarCache, visibleCalendarEvents } from '../src/sync/caldav/offline.ts';

const personal = 'https://calendar.test/personal/';
const team = 'https://calendar.test/team/';
const hidden = 'https://calendar.test/hidden/';
const calendars = [
  { url: personal, name: 'Προσωπικά', access: 'writable', visible: true },
  { url: team, name: 'Ομάδα', access: 'read-only', visible: true },
  { url: hidden, name: 'Hidden', access: 'writable', visible: false },
];

function resource(calendar, id, ...entries) {
  return {
    calendar, url: new URL(`${id}.ics`, calendar).href, etag: '"server"',
    data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...entries.flat(), 'END:VCALENDAR', ''].join('\r\n'),
  };
}

function entry(id, title, ...properties) {
  return [
    'BEGIN:VEVENT', `UID:${id}`, `SUMMARY:${title}`, ...properties, 'END:VEVENT',
  ];
}

test('calendar search matches Greek text and event metadata in visible calendars only', () => {
  const found = resource(team, 'team', entry('team', 'Συνάντηση', 'DTSTART;VALUE=DATE:20270327', 'DTEND;VALUE=DATE:20270328',
    'LOCATION:Λευκωσία', 'DESCRIPTION:Σημειώσεις ομάδας', 'URL:https://test.invalid/agenda'));
  const unseen = resource(hidden, 'hidden', entry('hidden', 'Συνάντηση', 'DTSTART;VALUE=DATE:20270327'));
  const broken = { ...resource(personal, 'broken'), data: 'invalid' };
  const index = indexCalendarEvents([unseen, broken, found], calendars);
  assert.equal(searchCalendarEvents(index, '').length, 0);
  for (const query of ['ΣΥΝΑΝΤΗΣΗ ΛΕΥΚΩΣΙΑ', 'σημειωσεισ ομαδασ', 'ομαδα 2027-03-27', 'test.invalid/agenda']) {
    assert.deepEqual(searchCalendarEvents(index, query).map(({ event, calendar }) => [event.source.url, calendar.name]),
      [[found.url, 'Ομάδα']]);
  }
  assert.deepEqual(searchCalendarEvents(index, 'Hidden'), []);
});

test('search returns the series and only stored exceptions and opens their original targets', () => {
  const meeting = resource(personal, 'weekly',
    entry('weekly', 'Weekly meeting', 'DTSTART;VALUE=DATE:20270327', 'RRULE:FREQ=WEEKLY'),
    entry('weekly', 'Weekly meeting moved', 'RECURRENCE-ID;VALUE=DATE:20270403', 'DTSTART;VALUE=DATE:20270404'),
    entry('weekly', 'Weekly meeting cancelled', 'RECURRENCE-ID;VALUE=DATE:20270410', 'DTSTART;VALUE=DATE:20270410', 'STATUS:CANCELLED'));
  const results = searchCalendarEvents(indexCalendarEvents([meeting], calendars), 'weekly meeting');
  assert.deepEqual(results.map(({ event }) => [event.title, event.date, !!event.recurrence]), [
    ['Weekly meeting moved', '2027-04-04', true],
    ['Weekly meeting', '2027-03-27', false],
  ]);
  const [moved, series] = results.map(({ event }) => event);
  assert.match(editCalendarEvent(moved, 'instance', { ...moved.draft, title: 'Edited appearance' }), /RECURRENCE-ID;VALUE=DATE:20270403/);
  assert.match(editCalendarEvent(series, 'series', { ...series.series, title: 'Edited series' }), /SUMMARY:Edited series/);
});

test('search reflects pending additions, replacements and deletions instead of duplicate cached versions', () => {
  const date = 'DTSTART;VALUE=DATE:20270327';
  const saved = resource(personal, 'event', entry('event', 'Old name', date));
  const updated = resource(personal, 'event', entry('event', 'New name', date));
  const removed = resource(personal, 'removed', entry('removed', 'Removed event', date));
  const draft = resource(personal, 'draft', entry('draft', 'Draft event', date));
  const cache = {
    ...emptyCalendarCache,
    resources: [saved, removed],
    changes: [
      { calendar: personal, url: saved.url, base: saved, data: updated.data },
      { calendar: personal, url: removed.url, base: removed, data: null },
      { calendar: personal, url: draft.url, base: null, data: draft.data },
    ],
  };
  const index = indexCalendarEvents(visibleCalendarEvents(cache), calendars);
  assert.deepEqual(index.map(({ event }) => [event.title, event.source.pending]), [['Draft event', true], ['New name', true]]);
  assert.deepEqual(searchCalendarEvents(index, 'old'), []);
  assert.deepEqual(searchCalendarEvents(index, 'removed'), []);
});
