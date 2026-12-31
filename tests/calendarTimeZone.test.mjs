// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { collectCalendarFeed } from '../src/calendar/events.ts';
import { deviceTimeZone } from '../src/features/calendar/useNow.ts';

const event = (name, start, end) => ({
  calendar: 'https://dav.example/c/', url: `https://dav.example/c/${name}.ics`, etag: '"1"',
  data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PlainDo//Test//EN', 'BEGIN:VEVENT', `UID:${name}`,
    'DTSTAMP:20261201T000000Z', `DTSTART${start}`, `DTEND${end}`, `SUMMARY:${name}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'),
});
// The same objects for every zone, as when the zone changes while the calendar is open.
const resources = [
  event('utc', ':20261211T210000Z', ':20261211T220000Z'),
  event('floating', ':20261211T230000', ':20261212T000000'),
  event('allday', ';VALUE=DATE:20261211', ';VALUE=DATE:20261212'),
];

test('event times follow a time zone that changes while PlainDo runs', async (t) => {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  for (const [zone, utc] of [['Europe/Athens', '2026-12-11 23:00'], ['Asia/Tokyo', '2026-12-12 06:00'], ['America/New_York', '2026-12-11 16:00']]) {
    process.env.TZ = zone;
    assert.equal(deviceTimeZone(), zone);
    const feed = await collectCalendarFeed(resources, '2026-12-10', '2026-12-14', new AbortController().signal);
    const shown = Object.fromEntries(feed.events.map((entry) => [entry.title, `${entry.date} ${entry.time}`.trim()]));
    assert.deepEqual(shown, { utc, floating: '2026-12-11 23:00', allday: '2026-12-11' });
  }
});
