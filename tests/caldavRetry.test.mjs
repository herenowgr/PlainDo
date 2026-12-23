// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEventTransport, refreshCalendars } from '../src/platform/caldav.ts';
import { calDavRetryDeadline, clearCalDavRetry, watchCalDavRetry, withCalDavRetry } from '../src/platform/caldavRetry.ts';
import { emptyCalendarCache, flushCalendarChanges, queueCalendarEvent } from '../src/sync/caldav/offline.ts';

const calendar = 'https://calendar.test/personal/';
const account = { id: 'a', endpoint: calendar, username: 'name', revision: '1', calendars: [{ url: calendar }] };

test('native CalDAV reads, writes and discovery share the saved account deadline', async (context) => {
  const now = 1_900_000_000_000;
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  const requests = [];
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_command, { payload }) => {
    requests.push(payload);
    if (payload.id === account.id && requests.length === 1) return { status: 503, retryAfter: '5' };
    return { status: 200, text: 'event' };
  } } };
  let wakes = 0;
  const unwatch = watchCalDavRetry(account.id, () => { wakes++; });
  try {
    const transport = calendarEventTransport(account);
    const url = calendar + 'one.ics';
    await assert.rejects(transport({ calendar, url, method: 'PUT', body: 'event', etag: '"v1"' }), { status: 503 });
    assert.equal(requests[0].etag, '"v1"');
    assert.equal(calDavRetryDeadline(account.id), now + 5000);
    const reloaded = await import('../src/platform/caldavRetry.ts?reloaded=1');
    assert.equal(reloaded.calDavRetryDeadline(account.id), now + 5000);
    await assert.rejects(transport({ calendar, url, method: 'GET' }), { status: 429 });
    await assert.rejects(refreshCalendars(account), { status: 429 });
    assert.equal(requests.length, 1);
    await calendarEventTransport({ ...account, id: 'b' })({ calendar, url, method: 'GET' });
    context.mock.timers.tick(4999);
    assert.equal(wakes, 0);
    context.mock.timers.tick(1);
    assert.equal(wakes, 1);
    await transport({ calendar, url, method: 'GET' });
    assert.deepEqual(requests.map(({ id, method }) => [id, method]), [['a', 'PUT'], ['b', 'GET'], ['a', 'GET']]);
  } finally {
    unwatch();
    clearCalDavRetry(account.id);
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test('unmount and account removal cancel the wake and ignore a response from the removed account', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let wakes = 0;
  const unwatch = watchCalDavRetry('removed', () => { wakes++; });
  let finish;
  const pending = withCalDavRetry('removed', () => new Promise((resolve) => { finish = resolve; }));
  await assert.rejects(withCalDavRetry('removed', async () => ({ status: 429, retryAfter: '3' })), { status: 429 });
  unwatch();
  clearCalDavRetry('removed');
  finish({ status: 503, retryAfter: '30' });
  await assert.rejects(pending, { status: 503 });
  assert.equal(calDavRetryDeadline('removed'), undefined);
  context.mock.timers.tick(30_000);
  assert.equal(wakes, 0);
});

test('the account wake lets the pinned Core journal reconcile and deliver a queued create once', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const savedAccount = { ...account, id: 'journal', calendars: [{ url: calendar, visible: true, access: 'writable' }] };
  const ical = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:one\r\nSUMMARY:Queued event\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  let cache = emptyCalendarCache;
  const store = { read: async () => cache, update: async (edit) => (cache = edit(cache)) };
  const requests = [];
  let created = false;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_command, { payload }) => {
    requests.push(payload);
    if (requests.length === 1) return { status: 429, retryAfter: '2' };
    if (payload.method === 'GET') return created ? { status: 200, text: ical, etag: '"saved"' } : { status: 404 };
    assert.equal(payload.create, true);
    assert.equal(payload.body, ical);
    assert.equal(created, false);
    created = true;
    return { status: 201, etag: '"saved"' };
  } } };
  const transport = calendarEventTransport(savedAccount);
  const flush = () => flushCalendarChanges(store, savedAccount, transport);
  const wakes = [];
  const unwatch = watchCalDavRetry(savedAccount.id, () => { wakes.push(flush()); });
  try {
    await queueCalendarEvent(store, savedAccount, { calendar, id: 'one', data: ical });
    await flush();
    assert.equal(cache.changes[0].attempt.data, ical);
    await flush();
    assert.deepEqual(requests.map(({ method }) => method), ['PUT']);
    context.mock.timers.tick(2000);
    assert.equal(wakes.length, 1);
    assert.equal((await wakes[0]).errors.size, 0);
    assert.deepEqual(requests.map(({ method }) => method), ['PUT', 'GET', 'PUT', 'GET']);
    assert.equal(cache.resources[0].data, ical);
    assert.deepEqual(cache.changes, []);
  } finally {
    unwatch();
    clearCalDavRetry(savedAccount.id);
    delete globalThis.window;
  }
});
