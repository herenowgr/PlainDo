// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { fitsAndroidCalendar, syncCalendarMove } from '../src/sync/caldav/moves.ts';
import { emptyCalendarCache } from '../src/sync/caldav/offline.ts';

function fixture(second = 'https://test.invalid/second/') {
  const first = 'https://test.invalid/first/';
  const data = newCalendarEvent({ ...emptyEventDraft('2026-12-15', first), title: 'Review', alarm: '5' }, 'review');
  const source = { calendar: first, url: first + 'review.ics', etag: '"original"', data };
  const destination = { calendar: second, url: second + 'new.ics', data };
  const remote = new Map([[source.url, source]]);
  const requests = [];
  let interrupt;
  const side = (calendar) => ({
    account: { endpoint: calendar, username: 'test', calendars: [{ url: calendar, access: 'writable' }] },
    readCache: async () => emptyCalendarCache,
    transport: async ({ method, url, ...request }) => {
      requests.push(method);
      const current = remote.get(url);
      if (method === 'GET') return current ? { status: 200, text: current.data, etag: current.etag } : { status: 404 };
      if (method === 'PUT') {
        assert.equal(request.create, true);
        if (current) return { status: 412 };
        remote.set(url, { ...destination, etag: '"target"' });
      } else {
        if (request.etag !== current.etag) return { status: 412 };
        remote.delete(url);
      }
      if (interrupt === method) { interrupt = undefined; throw new Error('Connection interrupted.'); }
      return { status: 204 };
    },
  });
  const move = { id: 'move', title: 'Review', origin: side(first).account, target: side(second).account, source, destination };
  const origin = side(first);
  const target = side(second);
  return { move, remote, requests, stopAt: (method) => { interrupt = method; },
    sync: () => syncCalendarMove(move, origin, target, async (etag) => { move.targetTag = etag; }) };
}

for (const method of ['PUT', 'DELETE']) {
  test(`recovers a calendar move after losing the ${method} response without duplicating the destination`, async () => {
    const f = fixture();
    f.stopAt(method);
    await assert.rejects(f.sync(), /interrupted/);
    assert.equal(f.remote.has(f.move.source.url), method === 'PUT');
    assert.equal(f.remote.get(f.move.destination.url).data, f.move.destination.data);
    await f.sync();
    assert.equal(f.remote.has(f.move.source.url), false);
    assert.deepEqual(f.requests.filter((verb) => verb !== 'GET'), ['PUT', 'DELETE']);
  });
}

test('keeps the original and the changed destination after losing the create response', async () => {
  const f = fixture();
  f.stopAt('PUT');
  await assert.rejects(f.sync(), /interrupted/);
  const remote = f.remote.get(f.move.destination.url);
  f.remote.set(remote.url, { ...remote, data: remote.data.replace('SUMMARY:Review', 'SUMMARY:Changed elsewhere') });
  await assert.rejects(f.sync(), /destination/);
  assert.equal(f.remote.has(f.move.source.url), true);
  assert.equal(f.requests.includes('DELETE'), false);
});

test('does not create the destination when the source has changed', async () => {
  const f = fixture();
  const original = f.remote.get(f.move.source.url);
  f.remote.set(original.url, { ...original, etag: '"changed"' });
  await assert.rejects(f.sync(), /original event changed/);
  assert.deepEqual(f.requests, ['GET']);
});

test('Android destinations accept a display reminder and reject data Android would discard', () => {
  const { move } = fixture();
  assert.equal(fitsAndroidCalendar(move.destination.data), true);
  assert.equal(fitsAndroidCalendar(move.destination.data.replace('ACTION:DISPLAY', 'ACTION:EMAIL')), false);
  assert.equal(fitsAndroidCalendar(move.destination.data.replace('SUMMARY:Review', 'SUMMARY:Review\r\nCLASS:PRIVATE')), false);
  assert.equal(fitsAndroidCalendar(move.destination.data.replace('SUMMARY:Review', 'SUMMARY;ALTREP="https://test.invalid/details":Review')), false);
  assert.equal(fitsAndroidCalendar(move.destination.data.replace('SUMMARY:Review', 'SUMMARY;LANGUAGE=el:Review')), false);
  assert.equal(fitsAndroidCalendar(move.destination.data.replace('BEGIN:VEVENT', 'METHOD:REQUEST\r\nBEGIN:VEVENT')), false);
  const floating = newCalendarEvent({ ...emptyEventDraft('2026-12-15', move.destination.calendar),
    title: 'Review', zone: 'floating' }, 'floating');
  assert.equal(fitsAndroidCalendar(floating), false);
  const zoned = newCalendarEvent({ ...emptyEventDraft('2026-12-15', move.destination.calendar),
    title: 'Review', zone: 'Europe/Athens' }, 'zoned');
  assert.equal(fitsAndroidCalendar(zoned), true);
  const allDay = newCalendarEvent({ ...emptyEventDraft('2026-12-15', move.destination.calendar),
    title: 'Review', allDay: true }, 'all-day');
  assert.equal(fitsAndroidCalendar(allDay), true);
});

test('recovering a previously queued lossy Android move never deletes the original', async () => {
  const f = fixture('https://android-00000000-0000-0000-0000-000000000001.android-calendar.invalid/1/');
  f.move.destination.data = f.move.destination.data.replace('SUMMARY:Review', 'SUMMARY;LANGUAGE=el:Review');
  f.move.targetTag = '"target"';
  f.remote.set(f.move.destination.url, { ...f.move.destination, etag: '"target"' });
  await assert.rejects(f.sync(), /details cannot be moved.*original has been kept/);
  assert.equal(f.remote.has(f.move.source.url), true);
  assert.deepEqual(f.requests, []);
});
