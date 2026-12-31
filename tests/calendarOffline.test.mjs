// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCalendarCache, flushCalendarChanges, queueCalendarEvent, refreshCalendarEventVersion, resolveCalendarConflict, syncCalendarCache, visibleCalendarEvents } from '../src/sync/caldav/offline.ts';
import { withCalendarCache } from '../src/platform/calendarCacheStore.ts';
import { emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { calendarEventUrl, calendarVersion, fetchCalendarChanges, fetchCalendarEvents, matchesOpenXchangeWrite, sameCalendarData } from '../src/sync/caldav/events.ts';

const personal = 'https://test.invalid/personal/';
const team = 'https://test.invalid/team/';
const account = {
  calendars: [
    { url: personal, name: 'Personal', visible: true, access: 'writable' },
    { url: team, name: 'Team', visible: true, access: 'read-only' },
  ],
};

function data(id, title) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PlainDo//Test//EN', 'BEGIN:VEVENT',
    `UID:${id}`, `SUMMARY:${title}`, 'DTSTAMP:20261001T080000Z', 'DTSTART:20261002T100000Z',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

function fixture() {
  let document = '{}';
  let tag = 0;
  const read = async () => ({ ...emptyCalendarCache, ...JSON.parse(document) });
  const store = { read, async update(edit) {
    const updated = edit(await read());
    document = JSON.stringify(updated);
    return updated;
  } };
  const server = new Map();
  const requests = [];
  const seed = (id, title, calendar = personal) => {
    const resource = { calendar, url: calendarEventUrl(calendar, id), data: data(id, title), etag: `"${++tag}"` };
    server.set(resource.url, resource);
    return resource;
  };
  const controls = { offline: false, loseWriteResponse: false };
  const transport = async (request) => {
    if (controls.offline) throw new Error('The CalDAV server is unreachable.');
    requests.push(request);
    const saved = server.get(request.url);
    if (request.method === 'GET') return saved ? { status: 200, text: saved.data, etag: saved.etag } : { status: 404 };
    if (request.create ? saved : request.etag !== saved?.etag) return { status: 412 };
    if (request.method === 'DELETE') {
      server.delete(request.url);
      return { status: 204 };
    }
    const etag = `"${++tag}"`;
    const stored = controls.transformWrite?.(request.body) ?? request.body;
    server.set(request.url, { calendar: request.calendar, url: request.url, data: stored, etag });
    if (controls.loseWriteResponse) {
      controls.loseWriteResponse = false;
      throw new Error('The CalDAV server is unreachable.');
    }
    return { status: 204, etag: controls.transformWrite ? undefined : etag };
  };
  const fetchEvents = async (_transport, calendar) => {
    if (controls.offline) throw new Error('The CalDAV server is unreachable.');
    return [...server.values()].filter((item) => item.calendar === calendar);
  };
  const sync = (profile = account) => syncCalendarCache(store, profile, transport, fetchEvents);
  return { store, server, sync, seed, requests, controls, transport };
}

test('a queued conditional edit follows the rediscovered collection spelling and preserves the resource URL', async () => {
  const f = fixture();
  const original = f.seed('keep-version', 'Old title');
  await f.sync();
  const edited = data('keep-version', 'New title');
  await queueCalendarEvent(f.store, account, { source: original, data: edited });
  await f.store.update((cache) => ({ ...cache, versions: { [personal]: 'old-version' } }));
  const address = personal.slice(0, -1);
  const renamed = { calendars: [{ ...account.calendars[0], url: address }] };
  const strictTransport = async (request) => {
    assert.equal(request.calendar, address);
    assert.equal(request.url, original.url);
    return f.transport(request);
  };
  const result = await flushCalendarChanges(f.store, renamed, strictTransport);
  assert.equal(result.errors.size, 0);
  assert.deepEqual(f.requests.find(({ method }) => method === 'PUT'), {
    method: 'PUT', calendar: address, url: original.url, etag: original.etag, body: edited,
  });
  const cache = await f.store.read();
  assert.deepEqual(cache.changes, []);
  assert.equal(cache.resources[0].calendar, address);
  assert.equal(cache.versions[personal], undefined);
});

test('opening an unversioned event obtains a strong ETag and saves with it after another unversioned refresh', async () => {
  const f = fixture();
  const server = f.seed('version', 'Original title');
  const listing = (_transport, calendar) => Promise.resolve([...f.server.values()]
    .filter((resource) => resource.calendar === calendar).map(({ etag, ...resource }) => resource));
  const sync = () => syncCalendarCache(f.store, account, f.transport, listing);
  await sync();
  const listed = visibleCalendarEvents(await f.store.read())[0];
  assert.equal(listed.etag, undefined);
  const verified = await refreshCalendarEventVersion(f.store, account, f.transport, listed);
  assert.equal(verified.etag, server.etag);
  assert.deepEqual(f.requests.map(({ method }) => method), ['GET']);
  await sync();
  await queueCalendarEvent(f.store, account, { source: verified, data: data('version', 'Edited title') });
  assert.deepEqual(await sync(), []);
  assert.equal(f.requests.find(({ method }) => method === 'PUT').etag, server.etag);
  assert.match(f.server.get(server.url).data, /Edited title/);
});

test('a later unversioned listing with changed content invalidates the previously fetched edit version', async () => {
  const f = fixture();
  const first = f.seed('changed', 'Original');
  await f.sync();
  const changed = f.seed('changed', 'On server');
  await syncCalendarCache(f.store, account, f.transport, async (_transport, calendar) =>
    calendar === personal ? [{ ...changed, etag: undefined }] : []);
  const [listed] = visibleCalendarEvents(await f.store.read());
  assert.equal(listed.etag, undefined);
  await assert.rejects(() => queueCalendarEvent(f.store, account, { source: first, data: data('changed', 'Offline edit') }), /changed/);
});

test('uses the strong listing tag across XML line ending normalization and preserves a concurrent edit on 412', async () => {
  for (const concurrent of [false, true]) {
    const f = fixture();
    const base = f.seed('version', 'Before');
    await f.sync();
    const edited = data('version', 'Device');
    await queueCalendarEvent(f.store, account, { source: base, data: edited });
    const transport = async (request) => {
      if (request.method === 'PUT' && concurrent) f.seed('version', 'Server');
      const response = await f.transport(request);
      return request.method === 'GET' ? { ...response, etag: undefined, text: response.text?.replaceAll('\r\n', '\n') } : response;
    };
    const profile = { calendars: account.calendars.slice(0, 1) };
    await syncCalendarCache(f.store, profile, transport, async () => [...f.server.values()]);
    assert.equal(f.requests.find(({ method }) => method === 'PUT')?.etag, base.etag);
    const [change] = (await f.store.read()).changes;
    if (concurrent) {
      assert.equal(change.conflict.server.data, data('version', 'Server').replaceAll('\r\n', '\n'));
      assert.equal(change.data, edited);
    } else {
      assert.equal(change, undefined);
      assert.equal(f.server.get(base.url).data, edited);
    }
  }
});

test('checking an event version cannot enable writes with a weak ETag or to a read-only calendar', async () => {
  const f = fixture();
  const event = f.seed('weak', 'Weak version');
  const shared = f.seed('shared', 'Shared', team);
  f.server.set(event.url, { ...event, etag: undefined });
  await f.sync();
  await assert.rejects(() => refreshCalendarEventVersion(f.store, account, f.transport, shared), /read-only/);
  const weak = async (request) => ({ ...await f.transport(request), etag: 'W/"weak"' });
  await assert.rejects(() => refreshCalendarEventVersion(f.store, account, weak, event), /save changes safely/);
  assert.equal(visibleCalendarEvents(await f.store.read()).find(({ url }) => url === event.url).etag, undefined);
  assert.deepEqual(f.requests.map(({ method }) => method), ['GET', 'REPORT']);
});

test('cached events and local creates, edits and deletions survive a disconnected sync', async () => {
  const f = fixture();
  const existing = f.seed('existing', 'Old title');
  const removed = f.seed('removed', 'Delete me');
  const shared = f.seed('shared', 'Shared event', team);
  await f.sync();
  f.controls.offline = true;
  await queueCalendarEvent(f.store, account, { source: existing, data: data('existing', 'Local edit') });
  await queueCalendarEvent(f.store, account, { source: removed, data: null });
  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'new', data: data('new', 'New event') });
  const pending = visibleCalendarEvents(await f.store.read()).find(({ url }) => url === calendarEventUrl(personal, 'new'));
  await queueCalendarEvent(f.store, account, { source: pending, data: data('new', 'New event edited offline') });
  await assert.rejects(() => queueCalendarEvent(f.store, account, { source: shared, data: null }), /writable/);
  assert.match((await f.sync()).join(' '), /unreachable/);
  assert.deepEqual(visibleCalendarEvents(await f.store.read()).map(({ url }) => url), [shared.url, existing.url, pending.url]);
  assert.equal((await f.store.read()).changes.length, 3);

  f.controls.offline = false;
  const remote = f.seed('remote', 'From a second device', team);
  await f.sync();
  assert.equal((await f.store.read()).changes.length, 0);
  assert.equal(f.server.has(removed.url), false);
  assert.match(f.server.get(existing.url).data, /Local edit/);
  assert.match(f.server.get(pending.url).data, /New event edited offline/);
  assert.ok(visibleCalendarEvents(await f.store.read()).some(({ url }) => url === remote.url));
});

test('a fresh create starts with a conditional PUT and preserves an existing event at the same address', async () => {
  for (const exists of [false, true]) {
    const f = fixture();
    const url = calendarEventUrl(personal, 'new');
    const otherEvent = exists ? f.seed('new', 'Independent server event') : undefined;
    await queueCalendarEvent(f.store, account, { calendar: personal, id: 'new', data: data('new', 'My event') });
    await f.sync();
    assert.deepEqual(f.requests.map(({ method }) => method), ['PUT', 'GET']);
    assert.equal(f.requests[0].create, true);
    if (otherEvent) {
      assert.deepEqual(f.server.get(url), otherEvent);
      assert.deepEqual((await f.store.read()).changes[0].conflict.server, otherEvent);
    } else {
      assert.equal((await f.store.read()).changes.length, 0);
    }
  }
});

test('a lost create response is confirmed on retry, even after another offline edit', async () => {
  const f = fixture();
  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'once', data: data('once', 'Draft') });
  f.controls.loseWriteResponse = true;
  await f.sync();
  const cached = await f.store.read();
  assert.equal(cached.changes[0].attempt.data, data('once', 'Draft'));
  await queueCalendarEvent(f.store, account, { source: visibleCalendarEvents(cached)[0], data: data('once', 'Edited draft') });
  await f.sync();
  assert.equal(f.requests.filter(({ create }) => create).length, 1);
  assert.equal(f.server.size, 1);
  assert.match([...f.server.values()][0].data, /Edited draft/);
  assert.equal((await f.store.read()).changes.length, 0);
});

test('a pending editor accepts the same event acknowledged with provider property ordering', async () => {
  const f = fixture();
  const submitted = data('reordered', 'Offline title');
  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'reordered', data: submitted });
  const opened = visibleCalendarEvents(await f.store.read())[0];
  await f.sync();
  const reordered = submitted.replace('UID:reordered\r\nSUMMARY:Offline title', 'SUMMARY:Offline title\r\nUID:reordered');
  f.server.set(opened.url, { calendar: personal, url: opened.url, data: reordered, etag: '"reordered"' });
  await f.sync();
  assert.equal(sameCalendarData(submitted, reordered), true);
  assert.equal(sameCalendarData(submitted, reordered.replace('Offline title', 'Other title')), false);
  await queueCalendarEvent(f.store, account, { source: opened, data: data('reordered', 'Follow-up edit') });
  await f.sync();
  assert.match(f.server.get(opened.url).data, /Follow-up edit/);
});

test('confirms an Open-Xchange rewrite without losing subsequent edits or trusting a different event', async () => {
  const f = fixture();
  const draft = { ...emptyEventDraft('2026-12-11', personal), title: 'Τεστ', zone: 'Europe/Athens' };
  const submitted = newCalendarEvent(draft, 'open-xchange');
  const zone = [
    'BEGIN:VTIMEZONE', 'TZID:Europe/Athens', 'BEGIN:DAYLIGHT', 'TZNAME:EEST',
    'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0300', 'DTSTART:19700329T030000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT', 'BEGIN:STANDARD',
    'TZNAME:EET', 'TZOFFSETFROM:+0300', 'TZOFFSETTO:+0200', 'DTSTART:19701025T040000',
    'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE',
  ].join('\r\n');
  f.controls.transformWrite = (body) => body
    .replace(/PRODID:[^\r\n]+/u, 'PRODID:-//Open-Xchange//8.54.538//EN')
    .replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/u, zone)
    .replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\nCLASS:PUBLIC\r\nPRIORITY:0\r\nTRANSP:OPAQUE\r\nCREATED:20261211T214827Z\r\n');
  const rewritten = f.controls.transformWrite(submitted);
  assert.equal(sameCalendarData(submitted, rewritten), false);
  assert.equal(matchesOpenXchangeWrite(rewritten, submitted), true);
  for (const different of [
    rewritten.replace('SUMMARY:Τεστ', 'SUMMARY:Server edit'),
    rewritten.replace('DTEND;TZID=Europe/Athens:20261211T100000', 'DTEND;TZID=Europe/Athens:20261211T110000'),
    rewritten.replace('TZOFFSETTO:+0200', 'TZOFFSETTO:+0100'),
    rewritten.replace('CLASS:PUBLIC', 'CLASS:PRIVATE'),
    rewritten.replace('TRANSP:OPAQUE', 'TRANSP:TRANSPARENT'),
    rewritten.replace('UID:open-xchange@', 'UID:different@'),
  ]) assert.equal(matchesOpenXchangeWrite(different, submitted), false);

  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'open-xchange', data: submitted });
  f.controls.loseWriteResponse = true;
  await f.sync();
  const cached = await f.store.read();
  await queueCalendarEvent(f.store, account, { source: visibleCalendarEvents(cached)[0],
    data: newCalendarEvent({ ...draft, title: 'Follow-up edit' }, 'open-xchange') });
  await f.sync();
  assert.equal((await f.store.read()).changes.length, 0);
  assert.equal(f.requests.filter(({ create }) => create).length, 1);
  assert.match([...f.server.values()][0].data, /SUMMARY:Follow-up edit/u);

  // An older build may already have stored the same receipt as a conflict.
  const legacy = fixture();
  await queueCalendarEvent(legacy.store, account, { calendar: personal, id: 'open-xchange', data: submitted });
  const url = calendarEventUrl(personal, 'open-xchange');
  const server = { calendar: personal, url, data: rewritten, etag: '"server"' };
  legacy.server.set(url, server);
  await legacy.store.update((cache) => ({ ...cache, changes: cache.changes.map((change) => ({
    ...change, attempt: { data: submitted }, conflict: { id: 'old-conflict', server },
  })) }));
  await legacy.sync();
  assert.deepEqual((await legacy.store.read()).changes, []);
  assert.ok(legacy.requests.every(({ method }) => method === 'GET'));

  const deleted = fixture();
  await queueCalendarEvent(deleted.store, account, { calendar: personal, id: 'open-xchange', data: submitted });
  await deleted.store.update((cache) => ({ ...cache, changes: cache.changes.map((change) => ({
    ...change, attempt: { data: submitted }, conflict: { id: 'old-conflict', server },
  })) }));
  await deleted.sync();
  assert.deepEqual((await deleted.store.read()).changes, []);
  assert.deepEqual(visibleCalendarEvents(await deleted.store.read()), []);
  assert.deepEqual(deleted.requests.map(({ method }) => method), ['GET']);
});

test('matches reordered Open-Xchange reminders with server-assigned IDs and preserves an existing ID', () => {
  const data = newCalendarEvent({ ...emptyEventDraft('2026-12-15', personal), title: 'Reminders', alarm: '0,10,60' }, 'alarm-multi');
  const alarms = data.match(/BEGIN:VALARM\r\n.*?END:VALARM\r\n/gsu);
  assert.equal(alarms.length, 3);
  const previous = alarms[1].replace('BEGIN:VALARM\r\n', 'BEGIN:VALARM\r\nUID:existing\r\n');
  const submitted = data.replace(alarms.join(''), [alarms[0], previous, alarms[2]].join(''));
  const addUid = (alarm, suffix) => alarm.replace('BEGIN:VALARM\r\n', `BEGIN:VALARM\r\nUID:efc41273-059a-4a40-8da8-75a935ced01${suffix}\r\n`);
  const received = data.replace(/PRODID:[^\r\n]+/u, 'PRODID:-//Open-Xchange//8.54.538//EN')
    .replace(alarms.join(''), [addUid(alarms[2], 'a'), previous, addUid(alarms[0], 'b')].join(''));
  assert.equal(matchesOpenXchangeWrite(received, submitted), true);
  assert.equal(matchesOpenXchangeWrite(received.replace('UID:existing', 'UID:different'), submitted), false);
});

test('confirms an Open-Xchange event when the server assigns a UID to its reminder', async () => {
  const f = fixture();
  const draft = { ...emptyEventDraft('2026-12-15', personal), title: 'Reminder', zone: 'Europe/Athens', alarm: '5' };
  const submitted = newCalendarEvent(draft, 'alarm-receipt');
  const alarmUid = 'efc41273-059a-4a40-8da8-75a935ced01d';
  f.controls.transformWrite = (body) => body
    .replace(/PRODID:[^\r\n]+/u, 'PRODID:-//Open-Xchange//8.54.538//EN')
    .replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\nCLASS:PUBLIC\r\nPRIORITY:0\r\nTRANSP:OPAQUE\r\n')
    .replace('BEGIN:VALARM\r\n', `BEGIN:VALARM\r\nUID:${alarmUid}\r\n`);

  const received = f.controls.transformWrite(submitted);
  assert.equal(matchesOpenXchangeWrite(received, submitted), true);
  assert.equal(matchesOpenXchangeWrite(received.replace('TRIGGER:-PT5M', 'TRIGGER:-PT10M'), submitted), false);
  assert.equal(matchesOpenXchangeWrite(received.replace('DESCRIPTION:Reminder', 'DESCRIPTION:Other'), submitted), false);
  assert.equal(matchesOpenXchangeWrite(received, submitted.replace('BEGIN:VALARM\r\n', 'BEGIN:VALARM\r\nUID:existing\r\n')), false);

  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'alarm-receipt', data: submitted });
  await f.sync();
  const cache = await f.store.read();
  assert.deepEqual(cache.changes, []);
  assert.equal(visibleCalendarEvents(cache)[0].data, received);

  const [server] = f.server.values();
  const restoreOldConflict = () => f.store.update((current) => ({ ...current, changes: [{
    calendar: personal, url: server.url, data: submitted, base: null, attempt: { data: submitted },
    conflict: { id: 'existing-conflict', server },
  }] }));
  await restoreOldConflict();
  await f.sync();
  assert.deepEqual((await f.store.read()).changes, []);
  assert.equal(f.requests.filter(({ method }) => method === 'PUT').length, 1);

  await restoreOldConflict();
  await resolveCalendarConflict(f.store, account, server.url, 'existing-conflict', 'device');
  await f.sync();
  assert.deepEqual((await f.store.read()).changes, []);
  assert.equal(f.requests.filter(({ method }) => method === 'PUT').length, 2);
});

test('confirms recurring Open-Xchange metadata rewrites while preserving recurrence and time zone rules', async () => {
  const f = fixture();
  const draft = { ...emptyEventDraft('2026-12-15', personal), title: 'Weekly event', zone: 'Europe/Athens' };
  const submitted = newCalendarEvent(draft, 'weekly-receipt')
    .replace('END:VEVENT', 'RRULE:FREQ=WEEKLY\r\nEXDATE:20261222T080000Z\r\nEND:VEVENT');
  f.controls.transformWrite = (body) => body
    .replace(/PRODID:[^\r\n]+/u, 'PRODID:-//Open-Xchange//8.54.538//EN')
    .replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\nCLASS:PUBLIC\r\n');

  const received = f.controls.transformWrite(submitted);
  assert.equal(matchesOpenXchangeWrite(received, submitted), true);
  for (const [before, after] of [
    ['RRULE:FREQ=WEEKLY', 'RRULE:FREQ=DAILY'],
    ['EXDATE:20261222T080000Z', 'EXDATE:20261229T080000Z'],
    ['TZOFFSETTO:+0300', 'TZOFFSETTO:+0400'],
  ]) {
    assert.ok(received.includes(before));
    assert.equal(matchesOpenXchangeWrite(received.replace(before, after), submitted), false);
  }
  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'weekly-receipt', data: submitted });
  f.controls.loseWriteResponse = true;
  await f.sync();
  await f.sync();
  assert.deepEqual((await f.store.read()).changes, []);
  assert.equal(f.server.size, 1);
  assert.equal(f.requests.filter(({ method }) => method === 'PUT').length, 1);
});

test('a remote deletion hides the old event while retaining a genuine local edit for review', async () => {
  const f = fixture();
  const base = f.seed('removed-remotely', 'Common title');
  await f.sync();
  const local = data('removed-remotely', 'Unsynced title');
  await queueCalendarEvent(f.store, account, { source: base, data: local });
  f.seed('removed-remotely', 'Other edit');
  await f.sync();
  const [before] = (await f.store.read()).changes;
  f.server.delete(base.url);
  f.requests.length = 0;
  await f.sync();
  const cache = await f.store.read();
  const [after] = cache.changes;
  assert.notEqual(after.conflict.id, before.conflict.id);
  assert.equal(after.conflict.server, null);
  assert.equal(after.data, local);
  assert.deepEqual(visibleCalendarEvents(cache), []);
  assert.deepEqual(f.requests.map(({ method }) => method), ['GET']);
  await assert.rejects(() => resolveCalendarConflict(f.store, account, base.url, before.conflict.id, 'server'), /changed/);
  await resolveCalendarConflict(f.store, account, base.url, after.conflict.id, 'server');
  assert.deepEqual((await f.store.read()).changes, []);
});

test('both conflict choices preserve unrelated changes and recheck a newer server version', async () => {
  const f = fixture();
  const base = f.seed('different', 'Common title');
  await f.sync();
  await queueCalendarEvent(f.store, account, { source: base, data: data('different', 'Device title') });
  await queueCalendarEvent(f.store, account, { calendar: personal, id: 'independent', data: data('independent', 'Unaffected') });
  const remote = f.seed('different', 'Remote title');
  await f.sync();
  const [change] = (await f.store.read()).changes;
  assert.equal(change.base.data, base.data);
  assert.equal(change.conflict.server.data, remote.data);
  assert.match(change.data, /Device title/);
  assert.ok(f.server.has(calendarEventUrl(personal, 'independent')));
  const later = f.seed('different', 'Newer server title');
  await resolveCalendarConflict(f.store, account, base.url, change.conflict.id, 'device');
  await f.sync();
  const [newConflict] = (await f.store.read()).changes;
  assert.equal(newConflict.conflict.server.data, later.data);
  await resolveCalendarConflict(f.store, account, base.url, newConflict.conflict.id, 'server');
  assert.equal((await f.store.read()).changes.length, 0);
  assert.ok(visibleCalendarEvents(await f.store.read()).some(({ data }) => data === later.data));
});

test('a deletion conflict can be applied after review and pending writes pause when access changes', async () => {
  const f = fixture();
  const base = f.seed('remove', 'Original title');
  await f.sync();
  await queueCalendarEvent(f.store, account, { source: base, data: null });
  const restricted = { calendars: account.calendars.map((calendar) => ({ ...calendar, mode: 'read-only' })) };
  assert.match((await f.sync(restricted)).join(' '), /waiting/);
  assert.equal(f.requests.length, 0);
  f.seed('remove', 'Server edit');
  await f.sync();
  const [pending] = (await f.store.read()).changes;
  assert.equal(pending.data, null);
  await resolveCalendarConflict(f.store, account, base.url, pending.conflict.id, 'device');
  await f.sync();
  assert.equal(f.server.has(base.url), false);
  assert.equal((await f.store.read()).changes.length, 0);
});

test('BF-40: skips the calendar download while the collection version is unchanged', async () => {
  const f = fixture();
  f.seed('a', 'First');
  let downloads = 0;
  let version = 'v1';
  const fetchEvents = async (_transport, calendar) => {
    downloads++;
    return [...f.server.values()].filter((item) => item.calendar === calendar);
  };
  const versionOf = async (_transport, calendar) => calendar === personal ? version : undefined;
  const sync = () => syncCalendarCache(f.store, account, f.transport, fetchEvents, versionOf);
  await sync();
  assert.equal(downloads, 2);
  const first = await f.store.read();
  assert.deepEqual(first.versions, { [personal]: 'v1' });
  const refreshed = [];
  const update = f.store.update;
  f.store.update = (edit) => update((cache) => {
    const result = edit(cache);
    assert.equal(result, cache, 'a versionless but unchanged listing must not rewrite the cache');
    return result;
  });
  await syncCalendarCache(f.store, account, f.transport, fetchEvents, versionOf, (at) => refreshed.push(at));
  f.store.update = update;
  assert.equal(refreshed.length, 1);
  // Personal is unchanged; Team reports no version and is always downloaded.
  assert.equal(downloads, 3);
  assert.equal((await f.store.read()).resources.length, first.resources.length);
  f.seed('b', 'Second');
  version = 'v2';
  await sync();
  assert.equal(downloads, 5);
  assert.ok((await f.store.read()).resources.some(({ data }) => data.includes('Second')));
});

test('CalDAV deltas page, multiget only changed events, and commit their token with data and deletions', async () => {
  const f = fixture();
  const profile = { calendars: account.calendars.slice(0, 1) };
  const good = (id) => data(id, id).replace('END:VEVENT', 'DTSTART:20261214T100000Z\r\nEND:VEVENT');
  const a = calendarEventUrl(personal, 'a');
  const b = calendarEventUrl(personal, 'b');
  const c = calendarEventUrl(personal, 'c');
  const root = (body) => `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`;
  const row = (url, properties) => `<d:response><d:href>${url}</d:href><d:propstat><d:prop>${properties}</d:prop>` +
    '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
  const status = (url, code) => `<d:response><d:href>${url}</d:href><d:status>HTTP/1.1 ${code} Status</d:status></d:response>`;
  const event = (url, id) => row(url, `<d:getetag>"${id}"</d:getetag><c:calendar-data>${good(id)}</c:calendar-data>`);
  const token = (id) => `<d:sync-token>urn:sync:${id}</d:sync-token>`;
  const requests = [];
  let server = 'initial';
  let multigetFailure;
  const transport = async (request) => {
    const body = request.body ?? '';
    requests.push(body);
    if (request.method === 'PROPFIND') return { status: 207, text: root(row(personal, token(server === 'initial' ? 1 : 4))) };
    if (body.includes('calendar-query')) return { status: 207, text: root(server === 'initial'
      ? event(a, 'a') + event(b, 'b') : event(a, 'reset') + event(c, 'c')) };
    if (body.includes('sync-collection')) {
      assert.equal(request.reportDepth, '0');
      if (server === 'expired') return { status: 403 };
      if (server === 'unsupported') return { status: 501 };
      const current = body.match(/urn:sync:(\d)/u)[1];
      const reply = server === 'initial' || current === '3' ? token(current) : current === '1'
        ? row(a, '<d:getetag>"new"</d:getetag>') + status(personal, 507) + token(2)
        : status(b, 404) + row(c, '<d:getetag>"c"</d:getetag>') + token(3);
      return { status: 207, text: root(reply) };
    }
    assert.ok(body.includes('calendar-multiget'));
    assert.equal(request.reportDepth, 'omit');
    assert.ok(body.includes('/personal/a.ics') && body.includes('/personal/c.ics') && !body.includes('/personal/b.ics'));
    return multigetFailure ?? { status: 207, text: root(event(a, 'new') + event(c, 'c')) };
  };
  const sync = () => syncCalendarCache(f.store, profile, transport, fetchCalendarEvents, calendarVersion,
    undefined, () => false, undefined, undefined, undefined, fetchCalendarChanges);
  assert.deepEqual(await sync(), []);
  const saved = (await f.store.read()).resources.find(({ url }) => url === a);
  await queueCalendarEvent(f.store, profile, { source: saved, data: good('local-pending') });
  requests.length = 0;
  assert.deepEqual(await sync(), []);
  assert.equal(requests.length, 1, 'an unchanged calendar only needs one small report');

  const before = await f.store.read();
  server = 'changed';
  multigetFailure = { status: 503 };
  assert.match((await sync()).join(), /HTTP 503/, JSON.stringify({ requests, versions: before.versions }));
  assert.deepEqual(await f.store.read(), before);

  multigetFailure = { status: 429, headers: new Headers({ 'Retry-After': '60' }) };
  assert.match((await sync()).join(), /HTTP 429/);
  assert.deepEqual(await f.store.read(), before);

  multigetFailure = undefined;
  assert.deepEqual(await sync(), []);
  const after = await f.store.read();
  assert.match(after.versions[personal], /urn:sync:3/);
  assert.deepEqual(after.resources.map(({ url, etag }) => [url, etag]), [[a, '"new"'], [c, '"c"']]);
  assert.deepEqual(after.changes, before.changes);

  server = 'expired';
  assert.deepEqual(await sync(), []);
  assert.match((await f.store.read()).versions[personal], /urn:sync:4/);
  server = 'unsupported';
  assert.deepEqual(await sync(), []);
  requests.length = 0;
  assert.deepEqual(await sync(), []);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].includes('propfind'));
});

test('a malformed REPORT entry retains its last valid copy and leaves the token eligible for retry', async () => {
  const f = fixture();
  const good = (id) => data(id, id).replace('END:VEVENT', 'DTSTART:20261214T100000Z\r\nEND:VEVENT').replaceAll('\r\n', '\n');
  const saved = { calendar: personal, url: calendarEventUrl(personal, 'first'), data: good('first') };
  await f.store.update((cache) => ({ ...cache, calendars: [personal], resources: [saved] }));
  const escapeXml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const response = (url, body) => `<d:response>${url ? `<d:href>${escapeXml(url)}</d:href>` : ''}<d:propstat>` +
    `<d:status>HTTP/1.1 200 OK</d:status><d:prop><c:calendar-data>${escapeXml(body)}</c:calendar-data></d:prop>` +
    '</d:propstat></d:response>';
  const second = calendarEventUrl(personal, 'second');
  let replies = [response(saved.url, 'invalid iCalendar'), response(second, good('second'))];
  let invalidXml = false;
  let downloads = 0;
  const transport = async () => {
    downloads++;
    return { status: 207, text: invalidXml ? '<invalid>' :
      `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${replies.join('')}</d:multistatus>` };
  };
  const profile = { calendars: account.calendars.slice(0, 1) };
  const sync = () => syncCalendarCache(f.store, profile, transport, fetchCalendarEvents, async () => 'v2');
  assert.match((await sync()).join(' '), /incomplete calendar/);
  const { resources, versions } = await f.store.read();
  assert.deepEqual(resources.find(({ url }) => url === saved.url), saved);
  assert.equal(resources.length, 2);
  assert.equal(versions[personal], undefined);
  await sync();
  assert.equal(downloads, 2);

  replies = [response(saved.url, good('first')), response(saved.url, good('other version')),
    response(second, good('second')), response(second, good('second'))];
  assert.match((await sync()).join(' '), /incomplete calendar/);
  assert.deepEqual((await f.store.read()).resources, resources);
  assert.equal((await f.store.read()).versions[personal], undefined);

  replies = [];
  invalidXml = true;
  assert.match((await sync()).join(' '), /did not return valid CalDAV discovery data/);
  assert.deepEqual((await f.store.read()).resources, resources);

  invalidXml = false;
  replies = [`<d:response><d:href>${personal}</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response>`];
  assert.match((await sync()).join(' '), /does not have permission/);
  assert.deepEqual((await f.store.read()).resources, resources);

  // An unidentifiable event can correspond to any cached entry. Keep the whole prior snapshot.
  const unaddressed = response(undefined, good('first'));
  for (const invalid of [unaddressed, response(personal, good('first')), response(team + 'first.ics', good('first'))]) {
    replies = [invalid, response(second, good('third'))];
    assert.match((await sync()).join(' '), /incomplete calendar/);
    assert.deepEqual((await f.store.read()).resources, resources);
    assert.equal((await f.store.read()).versions[personal], undefined);
  }
  replies = [response(saved.url, good('first')), response(second, good('second'))];
  assert.deepEqual(await sync(), []);
  assert.equal((await f.store.read()).versions[personal], 'v2');
});

test('a slow calendar refresh leaves the version check and writes free and cannot roll them back', { timeout: 5000 }, async () => {
  const f = fixture();
  const source = f.seed('version', 'Before the refresh');
  const profile = { endpoint: personal, username: 'test', calendars: account.calendars.slice(0, 1) };
  const { etag: _etag, ...unversioned } = source;
  await f.store.update((cache) => ({ ...cache, calendars: [personal], resources: [unversioned] }));
  const started = Promise.withResolvers();
  const report = Promise.withResolvers();
  const serialize = (task) => withCalendarCache(profile, task);
  const refreshed = [];
  const sync = syncCalendarCache(f.store, profile, f.transport, async () => {
    started.resolve();
    return report.promise;
  }, async () => 'older-report', (at) => refreshed.push(at), undefined, serialize);
  try {
    await started.promise;
    const versioned = await serialize(() => refreshCalendarEventVersion(f.store, profile, f.transport, unversioned));
    assert.equal(versioned.etag, source.etag);
    await queueCalendarEvent(f.store, profile, { source: versioned, data: data('version', 'Saved during refresh') });
    const { errors } = await serialize(() => flushCalendarChanges(f.store, profile, f.transport));
    assert.equal(errors.size, 0);
    assert.match(f.server.get(source.url).data, /Saved during refresh/);
  } finally { report.resolve([unversioned]); }
  assert.deepEqual(await sync, []);
  const current = await f.store.read();
  assert.deepEqual(current.changes, []);
  assert.deepEqual(current.resources, [f.server.get(source.url)]);
  assert.equal(current.versions?.[personal], undefined);
  assert.deepEqual(refreshed, []);
  assert.deepEqual(await f.sync(profile), []);
  assert.deepEqual((await f.store.read()).resources, [f.server.get(source.url)]);
  assert.deepEqual(f.requests.filter(({ method }) => method !== 'GET').map(({ method }) => method), ['PUT']);
});

test('BF-33: offline calendar edits survive an interruption at every request', async () => {
  async function scenario(fault) {
    const f = fixture();
    const existing = f.seed('existing', 'Original');
    const removed = f.seed('removed', 'To delete');
    await f.sync();
    await queueCalendarEvent(f.store, account, { source: existing, data: data('existing', 'Local edit') });
    await queueCalendarEvent(f.store, account, { source: removed, data: null });
    await queueCalendarEvent(f.store, account, { calendar: personal, id: 'new', data: data('new', 'New event') });
    let count = 0;
    const transport = f.transport;
    const faulty = async (request) => {
      const index = count++;
      if (fault?.kind === 'before' && fault.at === index) throw new Error('The CalDAV server is unreachable.');
      const response = await transport(request);
      if (fault?.kind === 'after' && fault.at === index) throw new Error('The CalDAV server is unreachable.');
      return response;
    };
    const fetchEvents = async (_transport, calendar) => [...f.server.values()].filter((item) => item.calendar === calendar);
    await syncCalendarCache(f.store, account, faulty, fetchEvents);
    await syncCalendarCache(f.store, account, transport, fetchEvents);
    await syncCalendarCache(f.store, account, transport, fetchEvents);
    const cache = await f.store.read();
    const server = [...f.server.values()].map(({ url, data: text }) => [url, text]).sort();
    return { count, cache, server };
  }
  const clean = await scenario();
  assert.equal(clean.cache.changes.length, 0);
  for (let at = 0; at < clean.count; at++) {
    for (const kind of ['before', 'after']) {
      const run = await scenario({ kind, at });
      const label = `${kind} #${at}`;
      assert.deepEqual(run.cache.changes, [], label);
      assert.deepEqual(run.server, clean.server, label);
      assert.deepEqual(visibleCalendarEvents(run.cache).map(({ url, data: text }) => [url, text]).sort(), clean.server, label);
    }
  }
});

test('changes made before a calendar was hidden are still sent, and its events are not downloaded', async () => {
  const f = fixture();
  const base = f.seed('kept', 'Original title');
  await f.sync();
  f.controls.offline = true;
  await queueCalendarEvent(f.store, account, { source: base, data: data('kept', 'Edited offline') });
  f.controls.offline = false;
  const hidden = { calendars: account.calendars.map((calendar) => calendar.url === personal ? { ...calendar, visible: false } : calendar) };
  await assert.rejects(() => queueCalendarEvent(f.store, hidden, { calendar: personal, id: 'new', data: data('new', 'New') }), /visible writable/);
  assert.deepEqual(await f.sync(hidden), []);
  assert.equal((await f.store.read()).changes.length, 0);
  assert.match(f.server.get(base.url).data, /Edited offline/);
  assert.ok(!f.requests.some(({ method }) => method === 'REPORT'));
});

test('a partial calendar answer keeps the unread events and is downloaded again next time', async () => {
  const f = fixture();
  const first = f.seed('first', 'First');
  const second = f.seed('second', 'Second');
  let partial = false;
  let downloads = 0;
  const fetchEvents = async (_transport, calendar) => {
    if (calendar === personal) downloads++;
    const events = [...f.server.values()].filter((item) => item.calendar === calendar);
    return partial ? Object.assign(events.filter(({ url }) => url !== second.url), { incomplete: [second.url] }) : events;
  };
  let token = 'token-1';
  const versionOf = async () => token;
  const sync = () => syncCalendarCache(f.store, account, f.transport, fetchEvents, versionOf);
  partial = true;
  await sync();
  partial = false;
  await sync();
  assert.equal(downloads, 2, 'a partial answer must not be remembered as the current version');
  await sync();
  assert.equal(downloads, 2, 'a complete answer is remembered');
  token = 'token-2';
  partial = true;
  await sync();
  assert.deepEqual((await f.store.read()).resources.map(({ url }) => url).sort(), [first.url, second.url].sort());
  await sync();
  assert.equal(downloads, 4);
});
