// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { eventForReminder, taskForReminder } from '../src/application/reminderActivation.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';

test('a task tap resolves by unique identity in the active collection', () => {
  const reminder = { key: 'tap', collection: 'active', line: 'Original id:t4', title: 'Original', id: 't4', at: '2026-12-25T10:00' };
  const records = readRecords({ ...emptyCollection(), 'todo.txt': 'Renamed id:t4\nOriginal id:t3\n' });
  assert.equal(taskForReminder('tap', 'active', [reminder], records)?.record.description, 'Renamed');
  assert.equal(taskForReminder('tap', 'other', [reminder], records), undefined);
  assert.equal(taskForReminder('tap', 'active', [reminder], records.slice(1)), undefined);
  const duplicate = readRecords({ ...emptyCollection(), 'todo.txt': 'Same\nSame\n' });
  assert.equal(taskForReminder('tap', 'active', [{ ...reminder, line: 'Same', id: undefined }], duplicate), undefined);
});

test('a calendar tap opens the identified recurring occurrence and rejects a different resource', () => {
  const source = { url: 'https://calendar.test/work/meeting.ics', calendar: 'https://calendar.test/work/', data: [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:weekly-meeting',
    'SUMMARY:Meeting', 'DTSTAMP:20261214T000000Z', 'DTSTART:20261214T140000Z',
    'DTEND:20261214T150000Z', 'RRULE:FREQ=WEEKLY;COUNT=4', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n') + '\r\n' };
  const key = JSON.stringify([source.url + '\nweekly-meeting\n2026-12-28T14:00:00Z', 0]);
  assert.equal(eventForReminder(key, [source])?.recurrence?.toString(), '2026-12-28T14:00:00Z');
  assert.equal(eventForReminder(key, [{ ...source, url: 'https://calendar.test/other/meeting.ics' }]), undefined);
  assert.equal(eventForReminder(key, [source, source]), undefined);
});
