// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarSearchEntries, editCalendarEvent } from '../src/calendar/events.ts';
import { androidEventTransport, fetchAndroidEvents, saveAndroidCalendar } from '../src/platform/androidCalendar.ts';
import { canMoveCalendarEvent } from '../src/sync/caldav/moves.ts';
import { emptyCalendarCache, flushCalendarChanges, queueCalendarEvent, syncCalendarCache } from '../src/sync/caldav/offline.ts';

for (const snapshotPending of [false, true]) {
  test(`an edited event with extended properties stays immovable (snapshot pending: ${snapshotPending})`, async (t) => {
    const endpoint = 'https://android-1ce70982-e75a-46a0-953d-e53acd2b8a18.android-calendar.invalid/';
    const calendar = endpoint + '1/09bf421faba3a6ef8911bee73ffa2c22/';
    let row = {
      key: 'android-8', etag: '"before"', title: 'Review event', _id: '8',
      dtstart: '1774850400000', dtend: '1774854000000', originalInstanceTime: null,
      allDay: '0', eventTimezone: 'UTC', accessLevel: '0', availability: '0',
      hasExtendedProperties: '1', reminders: [],
    };
    const storage = new Map();
    globalThis.localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
    globalThis.window = { __TAURI_INTERNALS__: {
      invoke: async (_, { payload }) => {
        if (payload.action === 'events') return { events: [row] };
        if (payload.action === 'put') row = { ...row, title: payload.event.title, etag: '"after"' };
        else assert.equal(payload.action, 'get');
        return { status: 200, event: row };
      },
    } };
    t.after(() => {
      delete globalThis.localStorage;
      delete globalThis.window;
    });
    const account = saveAndroidCalendar({ id: 'review', endpoint, provider: 'android', username: '',
      calendars: [{ url: calendar, visible: true, access: 'writable' }], defaultCalendar: calendar });
    const transport = androidEventTransport(account);
    const fetch = (_, url) => fetchAndroidEvents(account, url);
    let document = { ...emptyCalendarCache, calendars: [calendar], resources: await fetch(transport, calendar) };
    const store = { read: async () => document, update: async (edit) => (document = edit(document)) };
    const [before] = calendarSearchEntries(document.resources[0]);
    assert.equal(canMoveCalendarEvent(before), false);

    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const refresh = snapshotPending ? syncCalendarCache(store, account, transport, async (...args) => {
      started.resolve();
      await resume.promise;
      return fetch(...args);
    }) : undefined;
    if (refresh) await started.promise;
    try {
      await queueCalendarEvent(store, account, { source: before.source, data: editCalendarEvent(
        before, 'series', { ...before.draft, title: 'Edited title' },
      ) });
      assert.equal((await flushCalendarChanges(store, account, transport)).errors.size, 0);
      if (!snapshotPending) await syncCalendarCache(store, account, transport, fetch);
      assert.equal(document.changes.length, 0);
      const [saved] = calendarSearchEntries(document.resources[0]);
      assert.equal(saved.title, 'Edited title');
      assert.equal(canMoveCalendarEvent(saved), false, 'the saved event must still reject moves');
    } finally {
      resume.resolve();
      await refresh;
    }
  });
}
