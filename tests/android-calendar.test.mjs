// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { eventListFieldLoss } from '../src/application/calendarTransfers.ts';
import { androidEventData, androidEventFields, canEditRestrictedAndroidText, hasAndroidProviderReminders, matchesAndroidWrite } from '../src/calendar/androidEvents.ts';
import { calendarOccurrences, calendarSearchEntries, editCalendarEvent, emptyEventDraft, isTransferableCalendarEvent, newCalendarEvent } from '../src/calendar/events.ts';
import { cancelQueuedTransferCreate, emptyCalendarCache, queueCalendarEvent, syncCalendarCache } from '../src/sync/caldav/offline.ts';
import { canMoveCalendarEvent } from '../src/sync/caldav/moves.ts';
import { androidEventTransport, disconnectAndroidCalendar, patchAndroidEventText, saveAndroidCalendar } from '../src/platform/androidCalendar.ts';

const endpoint = 'https://android-1ce70982-e75a-46a0-953d-e53acd2b8a18.android-calendar.invalid/';
const calendar = endpoint + '1/09bf421faba3a6ef8911bee73ffa2c22/';
const key = '8fc28e00-fb1b-4e16-9f71-395c8bf5553a';
const row = {
  key, uid2445: `${key}@plaindo.local`, etag: '"native"', title: 'Calendar test',
  dtstart: String(Date.parse('2026-03-30T06:00:00Z')), dtend: String(Date.parse('2026-03-30T07:00:00Z')),
  originalInstanceTime: null, allDay: '0', eventTimezone: 'Europe/Athens', eventEndTimezone: null,
  reminders: [],
};
const resource = (data) => ({ calendar, url: new URL(`${key}.ics`, calendar).href, etag: row.etag, data });

test('native tentative events retain their status in calendar transfers', () => {
  const tentative = androidEventData({ ...row, eventStatus: '0' });
  assert.match(tentative, /STATUS:TENTATIVE/u);
  assert.doesNotMatch(androidEventData({ ...row, eventStatus: '1' }), /STATUS:TENTATIVE/u);
  assert.equal(canMoveCalendarEvent(calendarSearchEntries(resource(tentative))[0]), true);
});

test('only standalone Android events restricted by an unknown zone allow narrow text edits', () => {
  const native = { ...row, eventTimezone: 'Unknown/Provider' };
  const writable = { url: calendar, visible: true, access: 'writable' };
  const occurrence = (stored, source = {}) => calendarSearchEntries({
    ...resource(androidEventData(stored)), ...source,
  })[0];
  const event = occurrence(native);
  assert.equal(event.editRestriction, 'structure');
  assert.equal(canEditRestrictedAndroidText(event, writable), true);
  assert.throws(() => androidEventFields(event.source.data), /cannot edit/u);
  for (const blocked of [
    occurrence(row),
    occurrence({ ...native, invitation: '1' }),
    occurrence({ ...native, rrule: 'FREQ=DAILY;COUNT=2' }),
    occurrence(native, { etag: 'W/"weak"' }),
    { ...event, source: { ...event.source, pending: true } },
    { ...event, source: { ...event.source, conflicted: true } },
    { ...event, source: { ...event.source, transferring: true } },
  ]) assert.equal(canEditRestrictedAndroidText(blocked, writable), false);
  assert.equal(canEditRestrictedAndroidText(event, { ...writable, visible: false }), false);
  assert.equal(canEditRestrictedAndroidText(event, { ...writable, access: 'read-only' }), false);
});

test('Android text patch sends only changed fields with the original version', async () => {
  const stored = { ...row, eventTimezone: 'Unknown/Provider',
    description: 'Original notes\n\nPlainDo URL: https://example.com/meeting', reminders: [{ minutes: 25, method: 1 }] };
  const source = resource(androidEventData(stored));
  const storage = new Map();
  globalThis.localStorage = { getItem: (name) => storage.get(name), setItem: (name, value) => storage.set(name, value) };
  let latest = stored;
  let normalizeLocation = false;
  const calls = [];
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, { payload }) => {
    calls.push({ command, payload });
    if (payload.etag !== latest.etag) return { status: 412 };
    latest = { ...latest, eventLocation: normalizeLocation ? 'Provider value' : payload.event.location, etag: '"updated"' };
    return { status: 200, event: latest, etag: latest.etag };
  } } };
  try {
    const saved = saveAndroidCalendar(account);
    const updated = await patchAndroidEventText(saved, source, { location: 'Lab' });
    assert.deepEqual(calls, [{ command: 'android_calendar_native', payload: {
      action: 'patchText', calendar: 1, identity: '09bf421faba3a6ef8911bee73ffa2c22',
      key, etag: row.etag, event: { location: 'Lab' },
    } }]);
    assert.equal(updated.etag, '"updated"');
    const [before] = calendarSearchEntries(source);
    const [after] = calendarSearchEntries(updated);
    assert.deepEqual(after.draft, { ...before.draft, location: 'Lab' });
    assert.deepEqual(after.reminders, before.reminders);
    await assert.rejects(() => patchAndroidEventText(saved, source, { location: 'Stale' }), /changed in Android Calendar/u);
    assert.equal(latest.eventLocation, 'Lab');
    normalizeLocation = true;
    await assert.rejects(() => patchAndroidEventText(saved, updated, { location: 'Other' }), /returned different details/u);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});

test('an Android event can start and end at the same time', () => {
  const sent = newCalendarEvent({ ...emptyEventDraft('2026-03-30', calendar), title: row.title, zone: 'Europe/Athens', start: '09:00', end: '09:00' }, key);
  const fields = androidEventFields(sent);
  assert.deepEqual([fields.start, fields.end], [Number(row.dtstart), Number(row.dtstart)]);
  assert.equal(matchesAndroidWrite(androidEventData({ ...row, dtend: row.dtstart }), sent), true);
});

test('Android receipts compare persistent fields and instants, including DST and notes with a link', () => {
  const draft = { ...emptyEventDraft('2026-03-30', calendar), title: row.title, zone: 'Europe/Athens', start: '09:00', end: '10:00',
    notes: 'The notes', url: 'https://example.com/meeting', alarm: '15' };
  const sent = newCalendarEvent(draft, key);
  const stored = { ...row, description: 'The notes\n\nPlainDo URL: https://example.com/meeting', reminders: [{ minutes: 15, method: 1 }] };
  assert.equal(androidEventFields(sent).start, Number(row.dtstart));
  assert.equal(matchesAndroidWrite(androidEventData(stored), sent), true);
  assert.equal(matchesAndroidWrite(androidEventData({ ...stored, dtend: row.dtstart }), sent), false);
  assert.equal(matchesAndroidWrite(androidEventData({ ...stored, uid2445: 'another-id' }), sent), false);
  assert.equal(matchesAndroidWrite(androidEventData({ ...stored, reminders: [] }), sent), false);
});

test('editing the title of an Android event preserves both instants across a fall clock change', () => {
  const zones = [
    ['Europe/Athens', '2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z'],
    ['Europe/London', '2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z'],
    ['America/New_York', '2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'],
  ];
  for (const [zone, start, end] of zones) {
    const stored = { ...row, eventTimezone: zone, dtstart: String(Date.parse(start)), dtend: String(Date.parse(end)) };
    const data = androidEventData(stored);
    const [event] = calendarSearchEntries(resource(data));
    const edited = androidEventFields(editCalendarEvent(event, 'series', { ...event.draft, title: 'Edited title' }));
    assert.equal(edited.start, Date.parse(start), zone);
    assert.equal(edited.end, Date.parse(end), zone);
    assert.equal(edited.zone, zone);
  }
});

test('links on externally created Android events survive the provider round trip', () => {
  const stored = { ...row, key: 'android-8', uid2445: null, description: 'Original notes' };
  const [event] = calendarSearchEntries(resource(androidEventData(stored)));
  const sent = editCalendarEvent(event, 'series', { ...event.draft, url: 'https://example.com/meeting' });
  const receipt = androidEventData({ ...stored, description: androidEventFields(sent).notes });
  const [restored] = calendarSearchEntries(resource(receipt));
  assert.equal(restored.draft.url, 'https://example.com/meeting');
  assert.equal(restored.draft.notes, 'Original notes');
  assert.ok(matchesAndroidWrite(receipt, sent));
});

test('Android events with extended properties can be edited in place with their reminders', () => {
  const stored = { ...row, key: 'android-8', hasExtendedProperties: '1',
    reminders: [0, 30, 60].map((minutes) => ({ minutes, method: 1 })) };
  const [event] = calendarSearchEntries({
    ...resource(androidEventData(stored)), restrictTransfer: true,
  });
  assert.equal(event.writable, true);
  assert.equal(isTransferableCalendarEvent(event), false);
  assert.equal(canMoveCalendarEvent(event), false);
  const sent = editCalendarEvent(event, 'series', { ...event.draft, title: 'Edited title' });
  assert.deepEqual(androidEventFields(sent).reminders, [0, 30, 60]);
  assert.ok(matchesAndroidWrite(androidEventData({ ...stored, title: 'Edited title' }), sent));
  assert.equal(calendarSearchEntries(resource(androidEventData({ ...stored, invitation: '1' })))[0].writable, false);

  const series = { ...stored, dtend: null, duration: 'PT3600S', rrule: 'FREQ=DAILY;COUNT=3' };
  const exception = { ...stored, key: 'android-9', originalInstanceTime: stored.dtstart };
  const [restrictedSeries] = calendarSearchEntries(resource(androidEventData(series, [exception])));
  assert.equal(restrictedSeries.writable, false);
});

test('calendar-to-list disclosure preserves provider settings for the selected Android occurrence and write receipt', async () => {
  const master = { ...row, dtend: null, duration: 'PT3600S', rrule: 'FREQ=DAILY;COUNT=2', accessLevel: '0', availability: '0' };
  const original = Number(row.dtstart) + 86_400_000;
  const exception = { ...row, title: 'Different occurrence', originalInstanceTime: String(original),
    dtstart: String(original + 3_600_000), dtend: String(original + 7_200_000), accessLevel: '2', availability: '0' };
  const standalone = { ...row, accessLevel: '0', availability: '1' };
  const storage = new Map();
  const disclosure = 'Calendar settings stored by the provider';
  globalThis.localStorage = { getItem: (name) => storage.get(name), setItem: (name, value) => storage.set(name, value) };
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_, { payload }) => {
    if (payload.action === 'get') return { status: 200, event: master, exceptions: [exception], etag: row.etag };
    assert.equal(payload.action, 'put');
    return { status: 200, event: { ...standalone, title: payload.event.title }, etag: '"saved"' };
  } } };
  try {
    const transport = androidEventTransport(saveAndroidCalendar(account));
    const source = resource(androidEventData(standalone));
    const fetched = await transport({ method: 'GET', calendar, url: source.url });
    const [regular, selected] = calendarOccurrences(resource(fetched.text), '2026-03-30', '2026-04-01');
    assert.equal(regular.title, row.title);
    assert.equal(selected.title, exception.title);
    assert.ok(!eventListFieldLoss(regular).includes(disclosure));
    assert.deepEqual(eventListFieldLoss(selected).slice(1), [disclosure, 'Calendar repetition for this occurrence']);
    assert.deepEqual(eventListFieldLoss(selected, true).slice(1), [disclosure, 'Calendar repetition and other occurrences']);

    const legacy = resource(androidEventData({ ...row, accessLevel: '0', availability: '0' }));
    const [event] = calendarSearchEntries(legacy);
    assert.equal(canMoveCalendarEvent(event), true);
    const sent = editCalendarEvent(event, 'series', { ...event.draft, title: 'Updated title' });
    const receipt = await transport({ method: 'PUT', calendar, url: legacy.url, etag: legacy.etag, body: sent });
    assert.ok(matchesAndroidWrite(receipt.text, sent));
    const [saved] = calendarSearchEntries(resource(receipt.text));
    assert.deepEqual(eventListFieldLoss(saved).slice(1), [disclosure]);
    assert.equal(canMoveCalendarEvent(saved), false);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});

test('Android all-day dates remain exclusive on the provider and inclusive in the editor', () => {
  const stored = { ...row, allDay: '1', eventTimezone: 'UTC',
    dtstart: String(Date.parse('2026-03-30')), dtend: String(Date.parse('2026-04-01')) };
  const data = androidEventData(stored);
  const [event] = calendarOccurrences(resource(data), '2026-03-29', '2026-04-03');
  assert.equal(event.draft.date, '2026-03-30');
  assert.equal(event.draft.endDate, '2026-03-31');
  assert.equal(androidEventFields(data).end, Number(stored.dtend));
});

test('Android email reminders retain their type and can be edited on standalone and repeating events', () => {
  const stored = { ...row, key: 'android-8', allDay: '1', eventTimezone: 'UTC',
    dtstart: String(Date.parse('2026-12-16')), dtend: String(Date.parse('2026-12-17')),
    reminders: [{ minutes: 30, method: 1 }, { minutes: 430, method: 2 }] };
  const data = androidEventData(stored);
  const [event] = calendarSearchEntries(resource(data));
  assert.equal(event.writable, true);
  assert.equal(hasAndroidProviderReminders(data), false);
  assert.equal(event.draft.allDay, true);
  assert.equal(event.draft.alarm, '30,email:430');
  const [occurrence] = calendarOccurrences(resource(data), '2026-12-16', '2026-12-17');
  assert.deepEqual(occurrence.reminders.map(({ minutes }) => minutes), [30]);
  assert.equal(canMoveCalendarEvent(event), false);
  assert.equal(isTransferableCalendarEvent(event), false);
  const edited = editCalendarEvent(event, 'series', { ...event.draft, title: 'Edited title' });
  assert.deepEqual(androidEventFields(edited).reminders, [30]);
  assert.deepEqual(androidEventFields(edited).emailReminders, [430]);
  const updated = { ...stored, title: 'Edited title' };
  assert.ok(matchesAndroidWrite(androidEventData(updated), edited));
  assert.equal(matchesAndroidWrite(androidEventData({ ...updated, reminders: stored.reminders.slice(0, 1) }), edited), false);
  const changed = androidEventFields(editCalendarEvent(event, 'series', { ...event.draft,
    alarm: '30,email:30', repeat: 'FREQ=DAILY;COUNT=3' }));
  assert.deepEqual(changed.reminders, [30]);
  assert.deepEqual(changed.emailReminders, [30]);
  assert.equal(changed.repeat, 'FREQ=DAILY;COUNT=3');
  const series = { ...stored, rrule: 'FREQ=DAILY', dtend: null, duration: 'P1D' };
  assert.equal(calendarSearchEntries(resource(androidEventData(series)))[0].writable, true);
});

test('an Android reminder method outside the editor stays provider-managed', () => {
  const stored = { ...row, reminders: [{ minutes: 430, method: 3 }] };
  const data = androidEventData(stored);
  const [event] = calendarSearchEntries(resource(data));
  assert.equal(hasAndroidProviderReminders(data), true);
  const edited = editCalendarEvent(event, 'series', { ...event.draft, title: 'Edited title' });
  assert.deepEqual(androidEventFields(edited).providerReminders, ['430:3']);
  assert.throws(() => androidEventFields(editCalendarEvent(event, 'series', { ...event.draft, repeat: 'FREQ=DAILY' })),
    /provider-managed reminders/);
});

test('recurrence with selected weekdays, an inclusive end date and a monthly ordinal expands correctly', () => {
  const draft = { ...emptyEventDraft('2026-03-30', calendar), title: 'Planning', zone: 'Europe/Athens' };
  function dates(repeat, to) {
    const data = newCalendarEvent({ ...draft, repeat }, key);
    return calendarOccurrences(resource(data), '2026-03-30', to).map(({ date }) => date);
  }
  assert.deepEqual(dates('FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260408', '2026-04-15'),
    ['2026-03-30', '2026-04-01', '2026-04-06', '2026-04-08']);
  assert.deepEqual(dates('FREQ=MONTHLY;BYDAY=-1MO;COUNT=3', '2026-06-30'),
    ['2026-03-30', '2026-04-27', '2026-05-25']);
  assert.deepEqual(dates('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', '2026-06-30'),
    ['2026-03-31', '2026-04-30', '2026-05-31']);
  assert.throws(() => newCalendarEvent({ ...draft, calendar: 'https://calendar.example/calendar/', alarm: 'email:30' }, key),
    /Android calendar/);
});

test('Android recurring events preserve their original wall time and can be edited', () => {
  const stored = { ...row, dtend: null, duration: 'PT3600S', rrule: 'FREQ=DAILY;COUNT=3' };
  const data = androidEventData(stored);
  const events = calendarOccurrences(resource(data), '2026-03-29', '2026-04-03');
  assert.deepEqual(events.map((event) => [event.date, event.draft.start, event.writable]), [
    ['2026-03-30', '09:00', true], ['2026-03-31', '09:00', true], ['2026-04-01', '09:00', true],
  ]);
  const series = androidEventFields(editCalendarEvent(events[0], 'series', { ...events[0].series, title: 'Updated series' }));
  assert.equal(series.repeat, 'FREQ=DAILY;COUNT=3');
  assert.equal(series.duration, 'PT3600S');
  const changed = androidEventFields(editCalendarEvent(events[1], 'instance', { ...events[1].draft, title: 'Updated appearance', alarm: '0,5,90' }));
  assert.equal(changed.title, row.title);
  assert.equal(changed.exceptions[0].originalStart, Date.parse('2026-03-31T06:00:00Z'));
  assert.deepEqual(changed.exceptions[0].reminders, [0, 5, 90]);
  const removed = androidEventFields(editCalendarEvent(events[1], 'instance', null));
  assert.match(removed.exclusionDates, /20260331T060000Z/u);
  assert.equal(editCalendarEvent(events[0], 'series', null), null);
  const rescheduled = androidEventFields(editCalendarEvent(events[0], 'series', {
    ...events[0].series, start: '11:00', end: '12:00',
  }));
  assert.equal(rescheduled.start, Date.parse('2026-03-30T08:00:00Z'));
  assert.equal(rescheduled.end, Date.parse('2026-03-30T09:00:00Z'));
  const detached = editCalendarEvent(events[1], 'instance', { ...events[1].draft, start: '14:00', end: '15:00' });
  const [moved] = androidEventFields(detached).exceptions;
  assert.equal(moved.originalStart, Date.parse('2026-03-31T06:00:00Z'));
  assert.equal(moved.start, Date.parse('2026-03-31T11:00:00Z'));
  assert.equal(moved.end, Date.parse('2026-03-31T12:00:00Z'));
  const occurrence = calendarOccurrences(resource(detached), '2026-03-31', '2026-04-01')[0];
  const [edited] = androidEventFields(editCalendarEvent(occurrence, 'instance', { ...occurrence.draft, end: '16:00' })).exceptions;
  assert.equal(edited.start, moved.start);
  assert.equal(edited.end, Date.parse('2026-03-31T13:00:00Z'));
});

test('Android exclusions remove the matching recurring instances', () => {
  const stored = { ...row, dtend: null, duration: 'PT3600S', rrule: 'FREQ=DAILY;COUNT=4', exrule: 'FREQ=DAILY;COUNT=2' };
  const events = calendarOccurrences(resource(androidEventData(stored)), '2026-03-29', '2026-04-04');
  assert.deepEqual(events.map((event) => event.date), ['2026-04-01', '2026-04-02']);
});

test('a recurrence starting in the repeated hour retains its provider instant', () => {
  const start = Date.parse('2026-10-25T00:30:00Z');
  const stored = { ...row, dtstart: String(start), dtend: null, duration: 'PT3600S', rrule: 'FREQ=DAILY;COUNT=2',
    reminders: [{ minutes: 15, method: 1 }] };
  const [event] = calendarOccurrences(resource(androidEventData(stored)), '2026-10-24', '2026-10-28');
  assert.equal(event.reminderAt, start - 15 * 60_000);
  const [exception] = androidEventFields(editCalendarEvent(event, 'instance', {
    ...event.draft, title: 'First appearance',
  })).exceptions;
  assert.equal(exception.originalStart, start);
  assert.equal(exception.start, start);
  assert.equal(exception.end, start + 3_600_000);
});

const account = { id: 'android-test', endpoint, username: '', provider: 'android',
  calendars: [{ url: calendar, visible: true, access: 'writable' }], defaultCalendar: calendar };

function cacheStore(resources = []) {
  let document = { ...emptyCalendarCache, calendars: [calendar], resources };
  return { read: async () => document, update: async (edit) => (document = edit(document)) };
}

test('an Android event with a newer provider version cannot be deleted from a stale draft', async () => {
  const before = resource(androidEventData({ ...row, availability: '0' }));
  const after = { ...before, data: androidEventData({ ...row, availability: '1' }), etag: '"newer"' };
  const cache = cacheStore([before]);
  const methods = [];
  await queueCalendarEvent(cache, account, { source: before, data: null });
  await syncCalendarCache(cache, account, async ({ method }) => {
    methods.push(method);
    return { status: 200, text: after.data, etag: after.etag };
  }, async () => [after]);
  assert.deepEqual(methods, ['GET']);
  assert.equal((await cache.read()).changes[0].conflict.server.etag, after.etag);
});

test('stopping a legacy transfer discards only its queued calendar create', async () => {
  const data = androidEventData(row);
  const cache = cacheStore();
  await queueCalendarEvent(cache, account, { calendar, id: key, data });
  await queueCalendarEvent(cache, account, { calendar, id: 'other', data });
  await assert.rejects(() => cancelQueuedTransferCreate(cache, resource(data).url, calendar, data.replace('Calendar test', 'Different')));
  await cancelQueuedTransferCreate(cache, resource(data).url, calendar, data);
  assert.deepEqual((await cache.read()).changes.map(({ url }) => url), [new URL('other.ics', calendar).href]);
});

test('a legacy transfer stopped during its read cannot start the subsequent create', async () => {
  const cache = cacheStore();
  const data = androidEventData(row);
  const url = resource(data).url;
  await queueCalendarEvent(cache, account, { calendar, id: key, data });
  let allowed = true;
  const methods = [];
  await syncCalendarCache(cache, account, async ({ method }) => {
    methods.push(method);
    allowed = false;
    return { status: 404 };
  }, async () => [], undefined, undefined, () => allowed);
  assert.deepEqual(methods, ['GET']);
  await cancelQueuedTransferCreate(cache, url, calendar, data);
  assert.deepEqual((await cache.read()).changes, []);
});

test('disconnect and reconnect do not let an old Android transport start more requests', async () => {
  const storage = new Map();
  globalThis.localStorage = { getItem: (name) => storage.get(name), setItem: (name, value) => storage.set(name, value),
    removeItem: (name) => storage.delete(name) };
  let invoked = 0;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => { invoked++; return { status: 404 }; } } };
  try {
    const old = androidEventTransport(saveAndroidCalendar(account));
    const request = { method: 'GET', calendar, url: resource('').url };
    await old(request);
    disconnectAndroidCalendar();
    await assert.rejects(() => old(request), /disconnected/u);
    const current = androidEventTransport(saveAndroidCalendar(account));
    await assert.rejects(() => old(request), /disconnected/u);
    await current(request);
    assert.equal(invoked, 2);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});
