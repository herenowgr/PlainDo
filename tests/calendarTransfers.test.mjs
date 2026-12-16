// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { beginMoveToCalendar, beginMoveToList, eventListFieldLoss, listDraftForEvent, transferableRecord } from '../src/application/calendarTransfers.ts';
import { draftRecordLine } from '../src/application/recordEditor.ts';
import { calendarOccurrences, calendarSearchEntries, emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { decodeJournal, journalChange } from '../src/repository/localJournal.ts';
import { syncCalendarTransfers, verifyCalendarDestinations } from '../src/sync/calendarTransfers.ts';
import { reviewConflict, saveConflictResolution } from '../src/sync/webdav/resolution.ts';
import { openDavJournal, syncCollection } from '../src/sync/webdav/sync.ts';

const collection = 'https://calendar.test/work/';
const account = {
  endpoint: 'https://calendar.test/', username: 'test', revision: 'current',
  calendars: [{ url: collection, name: 'Work', access: 'writable', visible: true }],
};
const davAccount = { endpoint: 'https://dav.test/gtd/', username: 'test' };
const day = '2027-03-27';
const inbox = 'Original id:source';

async function fixture(source = inbox) {
  let head = null;
  let version = 0;
  const files = Object.fromEntries(Object.keys(emptyCollection()).map((file) => [file, { text: '', etag: '"0"' }]));
  const replaceFile = (file, text) => { files[file] = { text, etag: `"${++version}"` }; };
  replaceFile('inbox.txt', source);
  const store = {
    read: async () => decodeJournal(JSON.parse(head)),
    async compareAndWrite(expected, next) {
      const current = decodeJournal(JSON.parse(head));
      if ((current?.revision ?? null) !== expected) return { saved: false, current };
      head = JSON.stringify(next);
      return { saved: true, current: decodeJournal(JSON.parse(head)) };
    },
  };
  const dav = async (request) => {
    const saved = files[request.file];
    if (request.method === 'GET') return request.etag === saved.etag ? { status: 304 } : { status: 200, ...saved };
    if (request.etag !== saved.etag) return { status: 412 };
    replaceFile(request.file, request.body);
    return { status: 204 };
  };
  const remoteEvents = new Map();
  const cachedEvents = new Map();
  const queued = [];
  let lostDelete = false;
  let lostUpdate = false;
  let lostCreate = false;
  let failCreate = false;
  const calendar = {
    account,
    async transport(request) {
      const saved = remoteEvents.get(request.url);
      if (request.method === 'PUT' && request.create) {
        if (failCreate) throw new Error('Calendar unavailable.');
        if (saved) return { status: 412 };
        const event = { url: request.url, calendar: request.calendar, data: request.body, etag: `"${++version}"` };
        remoteEvents.set(request.url, event);
        if (lostCreate) { lostCreate = false; throw new Error('Response lost'); }
        return { status: 201, etag: event.etag };
      }
      if (!saved) return { status: 404 };
      if (request.method === 'GET') return { status: 200, text: saved.data, etag: saved.etag };
      if (request.etag !== saved.etag) return { status: 412 };
      if (request.method === 'PUT') {
        const updated = { ...saved, data: request.body, etag: `"${++version}"` };
        remoteEvents.set(request.url, updated);
        if (lostUpdate) { lostUpdate = false; throw new Error('Response lost'); }
        return { status: 204, etag: updated.etag };
      }
      remoteEvents.delete(request.url);
      if (lostDelete) { lostDelete = false; throw new Error('Response lost'); }
      return { status: 204 };
    },
    readCache: async () => ({ calendars: [collection], resources: [...cachedEvents.values()], changes: queued }),
    async storeReceipt(url, event) {
      if (event) cachedEvents.set(url, event);
      else cachedEvents.delete(url);
    },
    serialize: (task) => task(),
    refresh() {},
  };
  const addEvent = (id, fields = {}) => {
    const draft = { ...emptyEventDraft(day, collection), title: 'Calendar title', zone: 'UTC', ...fields };
    const event = { url: new URL(`${id}.ics`, collection).href, calendar: collection, data: newCalendarEvent(draft, id), etag: `"${++version}"` };
    remoteEvents.set(event.url, event);
    cachedEvents.set(event.url, event);
    return calendarSearchEntries(event)[0];
  };
  const receive = () => {};
  const advance = () => syncCalendarTransfers(store, dav, calendar, receive);
  const sync = () => syncCollection(store, dav, receive, (current, operations) => verifyCalendarDestinations(current, operations, calendar, dav));
  const save = async (prepare) => {
    const current = await store.read();
    const next = prepare(current);
    assert.equal((await store.compareAndWrite(current.revision, next)).saved, true);
    return next;
  };
  await openDavJournal(store, davAccount, files);
  return { store, dav, files, replaceFile, remoteEvents, cachedEvents, addEvent, advance, sync, save,
    hide: () => { calendar.account = { ...account, calendars: account.calendars.map((entry) => ({ ...entry, visible: false })) }; },
    failCreate: (value) => { failCreate = value; }, loseCreate: () => { lostCreate = true; }, loseDelete: () => { lostDelete = true; },
    loseUpdate: () => { lostUpdate = true; } };
}

test('list removal waits for the same calendar event and rechecks intervening WebDAV relationships', async () => {
  const f = await fixture();
  const original = readRecords((await f.store.read()).snapshot.collection)[0];
  const draft = { ...emptyEventDraft(day, collection), title: 'Moved to Calendar', allDay: true };
  await f.save((current) => beginMoveToCalendar(current, account, original, 'outgoing', draft));
  f.hide();
  f.loseCreate();
  assert.deepEqual(await f.advance(), []);
  assert.equal(f.remoteEvents.size, 1);
  assert.equal(f.files['inbox.txt'].text, inbox);

  const [event] = f.remoteEvents.values();
  const scheduled = (await f.store.read()).calendarTransfers[0];
  assert.ok(scheduled.removal);
  f.remoteEvents.delete(event.url);
  await assert.rejects(f.sync, /Calendar did not confirm/);
  assert.equal(f.files['inbox.txt'].text, inbox);

  f.remoteEvents.set(event.url, event);
  f.replaceFile('todo.txt', 'New dependency after:source');
  await assert.rejects(f.sync, /relationships/);
  assert.equal(f.files['inbox.txt'].text, inbox);
  f.replaceFile('todo.txt', '');
  await f.sync();
  await f.advance();
  assert.equal(f.files['inbox.txt'].text, '');
  assert.equal(f.remoteEvents.size, 1);
  assert.deepEqual((await f.store.read()).calendarTransfers, []);
});

test('calendar removal waits for confirmed WebDAV and recovers after a lost response without writing twice', async () => {
  const f = await fixture();
  const event = f.addEvent('event', { title: 'Calendar note:detail', notes: '@room +plan', location: 'Live' });
  const description = listDraftForEvent(event);
  const raw = draftRecordLine('', description, {}, day);
  assert.doesNotMatch(raw, /09h00|2027-03-27 ·/);
  await f.save((current) => beginMoveToList(current, account, event, 'incoming', 'reference.txt', raw, {}, [], true));
  await f.advance();
  assert.ok(f.remoteEvents.has(event.source.url));
  assert.equal(f.files['reference.txt'].text, '');
  f.hide();
  await f.sync();
  f.loseDelete();
  assert.match((await f.advance()).join(' '), /Response lost/);
  assert.equal(f.remoteEvents.has(event.source.url), false);
  assert.equal(f.cachedEvents.has(event.source.url), true);
  assert.equal((await f.store.read()).calendarTransfers.length, 1);
  await f.advance();
  assert.equal(f.cachedEvents.has(event.source.url), false);
  assert.deepEqual((await f.store.read()).calendarTransfers, []);
  assert.equal(f.files['reference.txt'].text.split('id:incoming').length, 2);
});

test('a stopped transfer after a failed create has no separate event write to resume', async () => {
  const f = await fixture();
  const original = readRecords((await f.store.read()).snapshot.collection)[0];
  const draft = { ...emptyEventDraft(day, collection), title: 'Stopped', allDay: true };
  await f.save((current) => beginMoveToCalendar(current, account, original, 'stopped', draft));
  f.failCreate(true);
  assert.match((await f.advance()).join(' '), /unavailable/u);
  const current = await f.store.read();
  assert.equal(current.calendarTransfers.length, 1);
  await f.save((journal) => ({ ...journal, revision: journal.revision + 1, calendarTransfers: [] }));
  f.failCreate(false);
  assert.deepEqual(await f.advance(), []);
  assert.equal(f.remoteEvents.size, 0);
  assert.equal(f.files['inbox.txt'].text, inbox);
});

test('a WebDAV conflict resolution cannot remove the source without confirming the calendar destination again', async () => {
  const f = await fixture('Original');
  const original = readRecords((await f.store.read()).snapshot.collection)[0];
  const draft = { ...emptyEventDraft(day, collection), title: 'Calendar title', zone: 'UTC' };
  const journal = await f.save((current) => beginMoveToCalendar(current, account, original, 'outgoing', draft));
  const event = { ...journal.calendarTransfers[0].event, etag: '"confirmed"' };
  f.remoteEvents.set(event.url, event);
  await f.advance();
  f.replaceFile('inbox.txt', 'Edited on WebDAV');
  const review = await reviewConflict(await f.sync(), f.dav);
  await saveConflictResolution(f.store, f.dav, review, { kind: 'edit', contents: { 'inbox.txt': '' } });
  await f.save((current) => journalChange(current, {
    ...current.snapshot, collection: { ...current.snapshot.collection, 'reference.txt': 'Independent note' },
  }, 'edit'));

  f.remoteEvents.delete(event.url);
  await assert.rejects(() => syncCollection(f.store, f.dav), /Calendar verification is required/);
  await assert.rejects(f.sync, /Calendar did not confirm/);
  assert.equal(f.files['inbox.txt'].text, 'Edited on WebDAV');
  assert.equal(f.files['reference.txt'].text, 'Independent note');
  assert.ok((await f.store.read()).webdav.resolution);

  f.remoteEvents.set(event.url, event);
  await f.sync();
  await f.advance();
  assert.equal(f.files['inbox.txt'].text, '');
  assert.equal(f.remoteEvents.size, 1);
  assert.deepEqual((await f.store.read()).calendarTransfers, []);
});

test('changed calendar sources, different accounts and incompatible conversions preserve originals', async () => {
  const f = await fixture();
  const event = f.addEvent('event');
  await f.save((current) => beginMoveToList(current, account, event, 'incoming', 'inbox.txt', 'Converted', {}, [], true));
  const close = async () => syncCalendarTransfers(f.store, () => { throw new Error('Unexpected WebDAV call'); }, undefined, () => {});
  assert.match((await close()).join(' '), /Reconnect/);
  await f.sync();
  f.addEvent('event', { title: 'Edited remotely' });
  assert.match((await f.advance()).join(' '), /changed/);
  assert.ok(f.remoteEvents.has(event.source.url));
  const calendarSeries = f.addEvent('series', { repeat: 'FREQ=WEEKLY' });
  await assert.rejects(() => f.save((current) => beginMoveToList(current, account, calendarSeries, 'series', 'inbox.txt', 'Series', {})),
    /standalone/);
  const files = { ...emptyCollection(), 'todo.txt': 'Item file:document.pdf' };
  assert.throws(() => transferableRecord(files, readRecords(files)[0]), /attachments/);
});

test('moving an event with reminders requires confirmation and saves the task before removing the event', async () => {
  const f = await fixture();
  const event = f.addEvent('alarm', { alarm: '15' });
  assert.deepEqual(eventListFieldLoss(event), [`Calendar schedule · 2027-03-27, ${event.time}–${event.endTime}`, 'Reminders']);
  await assert.rejects(() => f.save((current) => beginMoveToList(current, account, event, 'incoming', 'todo.txt', 'Converted', {})),
    /Confirm each calendar field/);
  await f.save((current) => beginMoveToList(current, account, event, 'incoming', 'todo.txt', 'Converted', {}, [], true));
  await f.advance();
  assert.ok(f.remoteEvents.has(event.source.url));
  await f.sync();
  assert.deepEqual(await f.advance(), []);
  assert.match(f.files['todo.txt'].text, /Converted/);
  assert.equal(f.remoteEvents.has(event.source.url), false);
});

test('moving one occurrence preserves the series and resumes after a lost response', async () => {
  const f = await fixture();
  const series = f.addEvent('series', { repeat: 'FREQ=DAILY;COUNT=3' });
  const occurrences = (source) => calendarOccurrences(source, '2027-03-27', '2027-03-31');
  const [, occurrence] = occurrences(series.source);
  await f.save((current) => beginMoveToList(current, account, occurrence, 'occurrence', 'inbox.txt', 'Converted occurrence', {}, [], true));
  await f.advance();
  assert.equal(occurrences(f.remoteEvents.get(series.source.url)).length, 3);
  await f.sync();
  f.loseUpdate();
  assert.match((await f.advance()).join(' '), /Response lost/);
  assert.deepEqual(await f.advance(), []);
  const remaining = f.remoteEvents.get(series.source.url);
  assert.deepEqual(occurrences(remaining).map(({ date }) => date), ['2027-03-27', '2027-03-29']);
  assert.equal(f.cachedEvents.get(series.source.url).data, remaining.data);
  assert.equal(f.files['inbox.txt'].text.split('Converted occurrence').length, 2);
  assert.deepEqual((await f.store.read()).calendarTransfers, []);
});
