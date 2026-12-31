// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { projectCalendarStatus, projectCalendarUids } from '../src/features/projects/projectCalendarPresentation.ts';

const now = Date.parse('2026-12-20T14:00:00Z');
const snapshot = {
  start: '2026-12-20T13:00:00Z', end: '2026-12-20T15:00:00Z',
  checkedAt: '2026-12-19T13:00:00Z', state: 'confirmed',
};
const link = { uid: 'appointment', snapshot };

test('only a verified start on the local calendar date shows Today', () => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    assert.equal(projectCalendarStatus(link, snapshot, undefined, now), 'today');
    assert.equal(projectCalendarStatus(link, { ...snapshot, start: '2026-12-21T02:00:00Z' }, undefined, now), 'today');
    assert.equal(projectCalendarStatus(link, { ...snapshot, start: '2026-12-20T02:00:00Z' }, undefined, now), undefined);
    assert.equal(projectCalendarStatus(link, { ...snapshot, start: '2026-12-20' }, undefined, now), 'today');
    assert.equal(projectCalendarStatus(link, undefined, undefined, now), 'unverified');
  } finally {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
});

test('only a fresh verified calendar without the UID or an explicit missing snapshot shows Not found', () => {
  assert.equal(projectCalendarStatus(link, undefined, { at: now, uids: new Set() }, now), 'missing');
  assert.equal(projectCalendarStatus(link, undefined, { at: Date.parse(snapshot.checkedAt), uids: new Set() }, now), 'unverified');
  assert.equal(projectCalendarStatus(link, undefined, { at: now, uids: new Set([link.uid]) }, now), 'unverified');
  assert.equal(projectCalendarStatus({ ...link, snapshot: { ...snapshot, state: 'missing' } }, undefined, undefined, now), 'missing');
});

test('raw calendar proof keeps UID evidence for an event outside the presentation date window', () => {
  const data = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:appointment', 'DTSTART:20200101T130000Z', 'DTEND:20200101T150000Z', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  assert.deepEqual(projectCalendarUids([{ data }]), new Set(['appointment']));
  assert.deepEqual(projectCalendarUids([]), new Set());
  assert.equal(projectCalendarUids([{ data: data.replace('UID:appointment\r\n', '') }]), undefined);
  assert.equal(projectCalendarUids([{ data: 'invalid' }]), undefined);
});
