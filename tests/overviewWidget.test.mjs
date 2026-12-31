// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { overviewCounts, overviewEvents } from '../src/application/overviewWidget.ts';
import { androidEventData } from '../src/calendar/androidEvents.ts';
import { projectCoverage } from '../src/application/projectCoverage.ts';
import { samplePath } from '../src/application/checklists.ts';
import { configureWeeklyReview } from '../src/application/weeklyReview.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import { calendarOccurrences } from '../src/calendar/events.ts';

const options = { views: [], scheduled: () => false, reviewActive: false };

test('Overview counts the whole day but sends only the next six unexpired events', t => {
  const date = '2026-12-31';
  const calendar = 'https://test.invalid/cal/';
  const data = ['BEGIN:VCALENDAR', 'VERSION:2.0',
    ...Array.from({ length: 7 }, (_, index) => [
      'BEGIN:VEVENT', `UID:${index}`, `SUMMARY:Meeting ${index}`,
      `DTSTART:20261231T${10 + index}0000`, `DTEND:20261231T${10 + index}3045`, 'END:VEVENT',
    ]).flat(), 'END:VCALENDAR', ''].join('\r\n');
  const events = calendarOccurrences({ data, calendar, url: calendar + 'day.ics' }, date, '2027-01-01');
  const snapshot = () => overviewEvents(events, [], date, time => time);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date + 'T10:30:44') });
  assert.equal(snapshot().events.length, 6);
  assert.equal(snapshot().events[0].end, Date.parse(date + 'T10:30:45'));
  t.mock.timers.tick(1000);
  assert.deepEqual(snapshot().events.map(event => event.title), events.slice(1).map(event => event.title));
  t.mock.timers.setTime(Date.parse(date + 'T15:40:00'));
  assert.deepEqual(snapshot().events.map(event => event.title), ['Meeting 6']);
  assert.equal(snapshot().eventCount, 7);
  t.mock.timers.setTime(Date.parse(date + 'T16:30:45'));
  assert.deepEqual(snapshot(), { eventCount: 7, events: [] });
});

test('the widget keeps both exact event ends in a repeated local hour', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-24') });
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Europe/Athens';
    const calendar = 'https://test.invalid/cal/';
    for (const hour of ['00', '01']) {
      const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:repeated', 'SUMMARY:Meeting',
        `DTSTART:20261025T${hour}3000Z`, `DTEND:20261025T${hour}4500Z`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
      const events = calendarOccurrences({ data, calendar, url: calendar + 'meeting.ics', etag: '"one"' }, '2026-10-25', '2026-10-26');
      const [shown] = overviewEvents(events, [], '2026-10-25', time => time).events;
      assert.equal(shown.end, Date.parse(`2026-10-25T${hour}:45:00Z`));

      const start = Date.parse(`2026-10-25T${hour}:30:00Z`);
      const series = androidEventData({
        key: 'id', title: 'Meeting', dtstart: String(start), dtend: null, duration: 'PT900S',
        eventTimezone: 'Europe/Athens', allDay: '0', originalInstanceTime: null, reminders: [], rrule: 'FREQ=DAILY;COUNT=2',
      });
      const recurring = calendarOccurrences({ data: series, calendar, url: calendar + 'series.ics', etag: '"two"' },
        '2026-10-25', '2026-10-27');
      const [first] = overviewEvents(recurring, [], '2026-10-25', time => time).events;
      const [second] = overviewEvents(recurring, [], '2026-10-26', time => time).events;
      assert.equal(first.end, start + 900_000);
      assert.equal(second.end, Date.parse('2026-10-26T01:45:00Z'));
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

const coverageFor = (collection, today, scheduled = options.scheduled) => {
  const records = readRecords(collection);
  const actions = actionViews(records, today);
  const coverage = projectCoverage(records, actions, today);
  const projects = records.filter(({ file }) => file === 'projects.txt');
  return { actions, projects: projects.map((project) => coverage(project, scheduled(project))) };
};

test('a valid future start covers its project before the action becomes available', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Available +available\nWaiting +waiting\nStarts +starts\nCalendar +event\nInvalid +invalid\nBlocked +blocked',
    'todo.txt': 'Call +available\nRead +starts t:2026-12-24\nInvalid date +invalid t:2026-02-30\nBlocked +blocked t:2026-12-24 after:t8\nCheck first id:t8',
    'waitingfor.txt': 'Reply +waiting',
  };
  const scheduled = ({ record }) => record.projects[0] === 'event';
  const now = coverageFor(collection, '2026-12-22', scheduled);
  assert.deepEqual(now.projects.map(({ tag, needsAttention }) => [tag, needsAttention]),
    [['available', false], ['waiting', false], ['starts', false], ['event', false], ['invalid', true], ['blocked', true]]);
  assert.deepEqual(now.projects[2].schedule, { kind: 'starts', date: '2026-12-24' });
  assert.deepEqual(now.projects[3].schedule, { kind: 'calendar' });
  assert.equal(now.actions.next.some(({ record }) => record.projects.includes('starts')), false);
  assert.equal(overviewCounts({ ...options, collection, scheduled }, '2026-12-22').projects, 2);
  const later = coverageFor(collection, '2026-12-24', scheduled);
  assert.equal(later.projects[2].schedule, undefined);
  assert.equal(later.actions.next.some(({ record }) => record.projects.includes('starts')), true);
  assert.equal(overviewCounts({ ...options, collection, scheduled }, '2026-12-24').projects, 2);
});

test('only an explicitly linked, valid future Tickler provides project coverage', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Direct +direct\nProject prerequisite +project after:t21\nAction prerequisite +action\nBogus +bogus\nDuplicate dates +date\nDuplicate identity +identity\nClosed +closed\nUnrelated +unrelated',
    'todo.txt': 'Follow the cue +action after:t22\nAnother record id:t24',
    'ticklers.txt': 'Call +direct t:2026-12-24\nProject cue id:t21 t:2026-12-24\nAction cue id:t22 t:2026-12-24\nBogus +bogus t:2026-02-30\nDuplicate +date t:2026-12-24 t:2026-12-25\nAmbiguous +identity id:t24 t:2026-12-24\nx Closed +closed t:2026-12-24\nUnlinked cue t:2026-12-24',
  };
  const now = coverageFor(collection, '2026-12-22');
  assert.deepEqual(now.projects.slice(0, 3).map(({ schedule }) => schedule),
    Array(3).fill({ kind: 'tickler', date: '2026-12-24' }));
  assert.deepEqual(now.projects.filter(({ needsAttention }) => needsAttention).map(({ tag }) => tag),
    ['bogus', 'date', 'identity', 'closed', 'unrelated']);
  assert.equal(now.actions.next.length, 0);
  assert.match(now.actions.all[1].reason, /duplicate ID/iu);
  const input = { ...options, collection };
  assert.equal(overviewCounts(input, '2026-12-22').projects, 5);
  const arrived = overviewCounts(input, '2026-12-24');
  assert.equal(arrived.inbox, 4);
  assert.equal(arrived.projects, 8);
});

test('the Overview widget counts what Home shows, for later days too', () => {
  const collection = {
    ...emptyCollection(),
    'inbox.txt': 'First\nSecond',
    'todo.txt': 'Call\nPay due:2026-12-20\nStarts later t:2026-12-24\nDue soon due:2026-12-22\nx Done',
    'projects.txt': 'Covered +covered\nNo step +empty\nWith an event +event',
    'waitingfor.txt': 'Reply due:2026-12-23\nOther',
    'ticklers.txt': 'Comes back t:2026-12-23',
  };
  collection['todo.txt'] += '\nStep +covered';
  const scheduled = (row) => row.raw.includes('+event');
  const today = overviewCounts({ ...options, collection, scheduled }, '2026-12-22');
  assert.deepEqual(today, { inbox: 2, next: 4, overdue: 1, projects: 1, followUps: 0, review: '', views: [] });
  const tomorrow = overviewCounts({ ...options, collection, scheduled }, '2026-12-23');
  assert.deepEqual([tomorrow.inbox, tomorrow.overdue, tomorrow.followUps], [3, 2, 1]);
  assert.equal(overviewCounts({ ...options, collection, scheduled }, '2026-12-24').next, 5);
});

test('the Overview widget shows a Weekly Review only when it is due or in progress', () => {
  const collection = configureWeeklyReview(emptyCollection(), { enabled: true, day: 3, path: samplePath, reset: true }, '2026-12-21');
  const review = (day, reviewActive = false) => overviewCounts({ ...options, collection: collection.collection ?? collection, reviewActive }, day).review;
  assert.equal(review('2026-12-22'), '');
  assert.equal(review('2026-12-23'), 'Due today');
  assert.equal(review('2026-12-22', true), 'Continue');
});

test('events keep their day, end and calendar color, all-day events first', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T08:00:00') });
  const event = (title, values) => ({ key: title, title, allDay: false, date: '2026-12-22', lastDate: '2026-12-22', endDate: '2026-12-22', time: '09:00', endTime: '10:00', source: { calendar: 'https://dav.example/work/' }, ...values });
  const events = [
    event('Early'),
    event('Night', { time: '22:00', endTime: '02:00', endDate: '2026-12-23', lastDate: '2026-12-23' }),
    event('Holiday', { allDay: true, time: '', endTime: '', endDate: '2026-12-23' }),
    event('Tomorrow', { date: '2026-12-23', lastDate: '2026-12-23', endDate: '2026-12-23' }),
  ];
  const calendars = [{ url: 'https://dav.example/work/', name: 'Work', color: '#3366cc', access: 'read-write', visible: true }];
  const today = overviewEvents(events, calendars, '2026-12-22', (time) => time);
  assert.equal(today.eventCount, 3);
  assert.deepEqual(today.events.map(({ title, time }) => [title, time]), [['Holiday', 'All day'], ['Early', '09:00'], ['Night', '22:00']]);
  assert.equal(today.events[1].color, '#3366cc');
  assert.equal(today.events[1].end, Date.parse('2026-12-22T10:00:00'));
  assert.equal(today.events[2].end, Date.parse('2026-12-23T00:00:00'));
  const next = overviewEvents(events, calendars, '2026-12-23', (time) => time);
  assert.deepEqual(next.events.map(({ title, time }) => [title, time]), [['Night', 'Until 02:00'], ['Tomorrow', '09:00']]);
});

test('Overview sends a converted email subject and provider without its message ID', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T08:00:00') });
  const date = '2026-12-22';
  const ordinary = { title: 'Ordinary event', date, lastDate: date, endDate: date, time: '14:30', endTime: '15:00',
    source: { calendar: 'https://dav.example/work/' } };
  const events = [ordinary,
    { ...ordinary, title: 'Review the kitchen invoice — Open in Thunderbird (mid:test@example.org)' },
    { ...ordinary, title: 'Check the samples — Άνοιγμα στο MailCraft (mid: test@example.org)', allDay: true },
    { ...ordinary, title: 'A reminder to open MailCraft' }];
  const originals = structuredClone(events);
  const result = overviewEvents(events, [], date, (time) => time === '14:30' ? '2:30 PM' : time);
  assert.deepEqual(result.events.map(({ title, time, mailClient }) => [title, time, mailClient]), [
    ['Check the samples', 'All day', 'MailCraft'], ['Ordinary event', '2:30 PM', undefined],
    ['Review the kitchen invoice', '2:30 PM', 'Thunderbird'], ['A reminder to open MailCraft', '2:30 PM', undefined],
  ]);
  assert.equal(result.eventCount, events.length);
  assert.ok(!Object.hasOwn(result.events[1], 'mailClient'));
  assert.doesNotMatch(JSON.stringify(result), /mid:|test@example\.org/u);
  assert.deepEqual(events, originals);
});
