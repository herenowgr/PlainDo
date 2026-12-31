// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinkAddition } from '../src/application/projectCalendarLinks.ts';
import { calendarLinkOccurrenceAbsent, projectCalendarLinkAddition } from '../src/application/projectCalendarIdentity.ts';
import { calendarOccurrences } from '../src/calendar/events.ts';
import { projectCalendarStatus } from '../src/features/projects/projectCalendarPresentation.ts';
import { calendarCacheStore, updateCalendarMoves } from '../src/platform/calendarCacheStore.ts';
import { enqueueCalendarDeletion, finishCalendarDeletions, holdCalendarDeletion, projectCalendarDeletions,
  trackCalendarDeletionWrites, undoCalendarDeletion } from '../src/platform/calendarDeletion.ts';
import { queueProjectCalendarLinks, savedProjectCalendarLinks } from '../src/platform/projectCalendarLinkJournal.ts';
import { flushCalendarChanges, queueCalendarEvent, resolveCalendarConflict, syncCalendarCache, visibleCalendarEvents } from '../src/sync/caldav/offline.ts';

const calendar = 'https://test.invalid/personal/';
const otherCalendar = 'https://test.invalid/other/';
const url = calendar + 'planning.ics';
const uid = 'planning@example.invalid';
const account = { endpoint: 'https://test.invalid/', username: 'test', calendars: [calendar, otherCalendar]
  .map((url) => ({ url, name: 'Personal', visible: true, access: 'writable' })) };
const collection = 'test collection';
const deadline = Date.parse('2027-01-19T13:00:05Z');
const now = Date.parse('2027-01-19T13:01:00Z');
const date = '2027-01-19';
const ics = (title = 'Kitchen planning', recurring = false) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, `SUMMARY:${title}`,
  'DTSTAMP:20270118T150000Z', 'DTSTART:20270119T140000Z', 'DTEND:20270119T150000Z',
  ...(recurring ? ['RRULE:FREQ=DAILY;COUNT=3'] : []), 'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n');

async function fixture(t, { recurring = false, pending } = {}) {
  const documents = new Map();
  const previousWindow = globalThis.window;
  const previousNative = globalThis.__TAURI_INTERNALS__;
  const accountKey = pickKey(account);
  const source = { calendar, url, data: ics('Kitchen planning', recurring), etag: '"original"' };
  const store = calendarCacheStore(account);
  const state = { remote: pending === 'create' ? null : source, loseResponse: false, loseCas: false, raced: false, reads: 0 };
  const requests = [];
  const native = { invoke: async (method, { scope, expected, next }) => {
    const saved = documents.get(scope) ?? null;
    if (method === 'read_local_journal') {
      if (scope === 'caldav') state.reads++;
      return structuredClone(saved);
    }
    assert.equal(method, 'commit_local_journal');
    if (state.loseCas && scope === 'caldav') { state.loseCas = false; state.raced = true; return { saved: false }; }
    if ((saved?.revision ?? null) !== expected) return { saved: false };
    documents.set(scope, structuredClone(next));
    return { saved: true };
  } };
  globalThis.window = { __TAURI_INTERNALS__: native };
  globalThis.__TAURI_INTERNALS__ = native;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousNative === undefined) delete globalThis.__TAURI_INTERNALS__; else globalThis.__TAURI_INTERNALS__ = previousNative;
  });
  documents.set('caldav', {
    format: 1, revision: 0, accounts: [{
      endpoint: account.endpoint, username: account.username, calendars: [calendar], changes: [],
      resources: state.remote ? [state.remote] : [],
    }],
  });
  if (pending) await queueCalendarEvent(store, account, pending === 'create'
    ? { calendar, id: 'planning', data: source.data }
    : { source, data: source.data.replace('Kitchen planning', 'Kitchen draft') });
  const shown = visibleCalendarEvents(await store.read())[0];
  const [event] = calendarOccurrences(shown, date, '2027-01-22');
  const checkedAt = new Date('2027-01-18T16:00:00Z');
  const identity = await projectCalendarLinkAddition({ ...event, source }, account, { checkedAt });
  await queueProjectCalendarLinks(collection, [createLinkAddition('p1', identity), createLinkAddition('p2', identity)]);
  const links = () => savedProjectCalendarLinks(collection).then(({ links }) => links);
  const hold = async (scope = 'series') => {
    await holdCalendarDeletion(store, account, event, scope, { collection, projectCount: 2, links: await links() }, deadline);
    return (await store.readDeletions())[0];
  };
  const transport = async (request) => {
    requests.push(request);
    if (request.method === 'GET') {
      return state.remote ? { status: 200, text: state.remote.data, etag: state.remote.etag } : { status: 404 };
    }
    if (request.etag !== state.remote?.etag) return { status: 412 };
    state.remote = request.method === 'DELETE' ? null : { ...source, etag: '"written"', data: request.body };
    if (state.loseResponse) throw new Error('The calendar is offline.');
    return { status: 204 };
  };
  const flush = (canWrite, current = store) => flushCalendarChanges(current, account, trackCalendarDeletionWrites(current, transport), canWrite);
  const settle = (current = store) => finishCalendarDeletions(current, transport);
  const enqueue = (deletion, current = store) => enqueueCalendarDeletion(current, account, deletion);
  const calls = () => requests.map(({ method }) => method);
  const queued = () => documents.get('caldav')?.deletions?.[accountKey] ?? [];
  return { store, state, source, event, identity, hold, enqueue, links, flush, settle, calls, queued, transport };
}

test('one journal snapshot pairs the cache and phase, and moves only conflict in the owning account', async (t) => {
  const f = await fixture(t);
  const held = await f.hold();
  const otherAccount = { ...account, username: 'a different user' };
  const move = {
    id: 'foreign move', title: 'Separate account', origin: otherAccount, target: otherAccount,
    source: f.source, destination: { ...f.source, url: otherCalendar + 'planning.ics', calendar: otherCalendar },
  };
  await updateCalendarMoves((moves) => [...moves, move]);
  await assert.rejects(updateCalendarMoves((moves) => [...moves, { ...move, id: 'matching account', origin: account }]), /deletion is pending/u);
  f.state.reads = 0;
  const snapshot = await f.store.readWithDeletions();
  assert.equal(f.state.reads, 1);
  assert.equal(snapshot.deletions[0].phase, 'held');
  assert.deepEqual(snapshot.cache.changes, []);
  await f.enqueue(held);
  const queued = await f.store.readWithDeletions();
  assert.equal(queued.deletions[0].phase, 'queued');
  assert.equal(queued.cache.changes.length, 1);
});

function pickKey({ endpoint, username }) { return JSON.stringify([endpoint, username]); }

for (const pending of ['create', 'edit']) {
  test(`held deletion survives a restart and Undo leaves the existing pending ${pending} intact`, async (t) => {
    const f = await fixture(t, { pending });
    const before = (await f.store.read()).changes;
    const held = await f.hold();
    const restarted = calendarCacheStore(account);
    assert.equal((await restarted.readDeletions())[0].until, deadline);
    assert.deepEqual((await restarted.read()).changes, before);
    assert.deepEqual(visibleCalendarEvents(projectCalendarDeletions(await restarted.read(), await restarted.readDeletions())), []);
    assert.deepEqual(f.calls(), []);
    await undoCalendarDeletion(restarted, held.id);
    await f.enqueue(held, restarted);
    assert.deepEqual((await restarted.read()).changes, before);
    assert.deepEqual(f.queued(), []);
    assert.equal((await f.links()).length, 2);
  });
}

test('expiry of an unpublished creation cancels the draft without requesting deletion', async (t) => {
  const f = await fixture(t, { pending: 'create' });
  await f.enqueue(await f.hold());
  assert.deepEqual((await f.store.read()).changes, []);
  await f.flush();
  assert.deepEqual(f.calls(), []);
  assert.deepEqual(f.queued(), []);
});

test('a conditional DELETE persists its receipt, then stable removals replay without removing a new addition', async (t) => {
  const f = await fixture(t);
  const held = await f.hold();
  f.state.loseCas = true;
  await Promise.all([f.enqueue(held, calendarCacheStore(account)), f.enqueue(held)]);
  assert.equal(f.state.raced, true);
  assert.equal((await f.store.read()).changes.length, 1);
  await assert.rejects(undoCalendarDeletion(f.store, held.id), /no longer be undone/u);
  await f.flush();
  assert.deepEqual(f.calls(), ['GET', 'DELETE', 'GET']);
  assert.equal(f.queued()[0].phase, 'received');
  assert.equal((await f.links()).length, 2);
  const newAddition = createLinkAddition('p2', f.identity);
  await queueProjectCalendarLinks(collection, [newAddition]);
  const restarted = calendarCacheStore(account);
  await assert.rejects(finishCalendarDeletions(restarted, async () => ({ status: 404 }), async (...input) => {
    await queueProjectCalendarLinks(...input);
    throw new Error('Interrupted after queuing the project removals');
  }), /Interrupted/u);
  assert.deepEqual((await f.links()).map(({ additions }) => additions), [[newAddition.id]]);
  await f.settle(restarted);
  assert.equal((await savedProjectCalendarLinks(collection)).pending, 5);
  assert.deepEqual(f.queued(), []);
});

for (const outcome of ['external deletion after the final gate', 'a response lost after actual deletion']) {
  test(`${outcome} retains both project links`, async (t) => {
    const f = await fixture(t);
    await f.enqueue(await f.hold());
    if (outcome.startsWith('external')) {
      let first = true;
      await f.flush(() => { const allowed = first; first = false; return allowed; });
      assert.deepEqual(f.calls(), ['GET']);
      assert.deepEqual((await f.store.read()).changes[0].attempt, { data: null });
      f.state.remote = null;
    } else {
      f.state.loseResponse = true;
      await f.flush();
      assert.deepEqual(f.calls(), ['GET', 'DELETE']);
    }
    assert.equal(f.queued()[0].phase, 'queued');
    const restarted = calendarCacheStore(account);
    await f.flush(undefined, restarted);
    await f.settle(restarted);
    assert.deepEqual(f.queued(), []);
    const links = await f.links();
    assert.equal(links.length, 2);
    assert.equal(projectCalendarStatus(links[0], undefined, { uids: new Set(), at: now }, now), 'missing');
  });
}

test('a stale event fails expiry validation and a remote version choice cancels the link-removal intent', async (t) => {
  const f = await fixture(t);
  const held = await f.hold();
  const revised = { ...f.source, data: ics('Revised appointment'), etag: '"revised"' };
  await f.store.update((cache) => ({ ...cache, resources: [revised] }));
  await assert.rejects(f.enqueue(held), { name: 'Error', message: /event changed/u });
  assert.deepEqual((await f.store.read()).changes, []);
  assert.equal(f.queued()[0].phase, 'held');
  await f.store.update((cache) => ({ ...cache, resources: [f.source] }));
  await f.enqueue(held);
  f.state.remote = revised;
  await f.flush();
  const { conflict } = (await f.store.read()).changes[0];
  await resolveCalendarConflict({ read: f.store.read, update: (edit) => f.store.resolveDeletion(url, 'server', edit) },
    account, url, conflict.id, 'server');
  assert.deepEqual(f.queued(), []);
  assert.equal((await f.links()).length, 2);
  assert.deepEqual(f.calls(), ['GET']);
});

test('a recurring deletion writes the exact occurrence EXDATE, leaves the series and other calendar, then unlinks only observed additions', async (t) => {
  const f = await fixture(t, { recurring: true });
  const [, next] = calendarOccurrences(f.source, date, '2027-01-22');
  const checkedAt = new Date('2027-01-18T16:00:00Z');
  const sibling = await projectCalendarLinkAddition(next, account, { checkedAt });
  const sameUidElsewhere = await projectCalendarLinkAddition({ ...f.event, source: { ...f.source, calendar: otherCalendar } }, account, { checkedAt });
  await queueProjectCalendarLinks(collection, [createLinkAddition('p1', sibling), createLinkAddition('p3', sameUidElsewhere)]);
  const observed = (await f.links()).filter((link) => link.source.key === f.identity.source.key &&
    link.occurrence.value === f.identity.occurrence.value);
  await holdCalendarDeletion(f.store, account, f.event, 'instance', { collection, links: observed, projectCount: 2 }, deadline);
  await f.enqueue(f.queued()[0]);
  await f.flush();
  assert.deepEqual(f.calls(), ['GET', 'PUT', 'GET']);
  assert.equal(calendarLinkOccurrenceAbsent(f.state.remote.data, uid, f.identity.occurrence), true);
  assert.equal(calendarLinkOccurrenceAbsent(f.state.remote.data, uid, sibling.occurrence), false);
  assert.equal(projectCalendarStatus(observed[0], undefined, { at: now, uids: new Set([uid]), resources: [f.state.remote] }, now), 'missing');
  await f.settle();
  const remaining = await f.links();
  assert.deepEqual(remaining.map(({ project }) => project).sort(), ['p1', 'p3']);
  assert.equal(calendarOccurrences(f.state.remote, date, '2027-01-22').length, 2);
});

test('Undo during an in-flight calendar refresh prevents expiry from deleting the event', { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const held = await f.hold();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const sync = syncCalendarCache(f.store, account, f.transport, async (_transport, address) => {
    started.resolve();
    await release.promise;
    return address === calendar ? [f.source] : [];
  });
  try {
    await started.promise;
    await undoCalendarDeletion(f.store, held.id);
    await f.enqueue(held);
    assert.deepEqual(f.queued(), []);
    assert.deepEqual((await f.store.read()).changes, []);
    assert.equal(f.state.remote?.url, url);
  } finally { release.resolve(); }
  assert.deepEqual(await sync, []);
  await f.flush();
  assert.deepEqual(f.calls().filter((method) => method !== 'GET'), []);
  assert.deepEqual(visibleCalendarEvents(await f.store.read()).map((event) => event.url), [url]);
  assert.equal((await f.links()).length, 2);
});
