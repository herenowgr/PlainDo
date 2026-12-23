// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { overviewCounts, overviewEvents } from '../src/application/overviewWidget.ts';
import { samplePath } from '../src/application/checklists.ts';
import { configureWeeklyReview } from '../src/application/weeklyReview.ts';
import { emptyCollection } from '../src/core/models/collection.ts';

const options = { views: [], scheduled: () => false, reviewActive: false };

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

test('events keep their day, end and calendar color, all-day events first', () => {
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
