// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { decodeLinkOperation, projectCalendarLinks } from '../src/application/projectCalendarLinks.ts';
import { resolveTransferProjectIds } from '../src/application/transferProjects.ts';
import { calendarSearchEntries, emptyEventDraft, newCalendarEvent } from '../src/calendar/events.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { syncCalendarTransfers, verifyCalendarDestinations } from '../src/sync/calendarTransfers.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { syncCollection } from '../src/sync/webdav/sync.ts';

const collection = 'https://calendar.test/work/';
const account = {
  endpoint: 'https://calendar.test/', username: 'test', revision: 'current',
  calendars: [{ url: collection, name: 'Work', access: 'writable', visible: true }],
};
const davAccount = { endpoint: 'https://dav.test/gtd/', username: 'test' };
const day = '2027-03-27';
const inbox = 'Original id:source';

function memoryJournal(serialized = 'null', decode = decodeJournal, omitSavedCurrent = false) {
  let head = serialized;
  return {
    read: async () => decode(JSON.parse(head)),
    async compareAndWrite(expected, next) {
      const current = decode(JSON.parse(head));
      if ((current?.revision ?? null) !== expected) return { saved: false, current };
      head = JSON.stringify(next);
      return { saved: true, current: omitSavedCurrent ? next : decode(JSON.parse(head)) };
    },
    serialize: () => head,
  };
}

async function fixture(source = inbox, store = memoryJournal(), open = openDavJournal, restored) {
  let version = restored?.version ?? 0;
  const files = restored?.files ?? Object.fromEntries(Object.keys(emptyCollection()).map((file) => [file, { text: '', etag: '"0"' }]));
  const replaceFile = (file, text) => { files[file] = { text, etag: `"${++version}"` }; };
  if (!restored) replaceFile('inbox.txt', source);
  const writes = restored?.writes ?? [];
  let lostListWrite = false;
  const dav = async (request) => {
    const saved = files[request.file];
    if (request.method === 'GET') return request.etag === saved.etag ? { status: 304 } : { status: 200, ...saved };
    if (request.etag !== '"plaindo-outdated-version"') writes.push(`list:${request.file}`);
    if (request.etag !== saved?.etag) return { status: 412 };
    replaceFile(request.file, request.body);
    result.afterRemoteWrite?.();
    if (lostListWrite) { lostListWrite = false; throw new Error('List write response lost'); }
    return { status: 204 };
  };
  const remoteEvents = new Map(restored?.remoteEvents);
  const cachedEvents = new Map(restored?.cachedEvents);
  const queued = [];
  let lostDelete = false;
  let lostUpdate = false;
  let lostCreate = false;
  let failCreate = false;
  const calendar = {
    account,
    async transport(request) {
      const saved = remoteEvents.get(request.url);
      if (request.method !== 'GET') writes.push(`event:${request.method}`);
      if (request.method === 'PUT' && request.create) {
        if (failCreate) throw new Error('Calendar unavailable.');
        if (saved) return { status: 412 };
        const event = { url: request.url, calendar: request.calendar, data: request.body, etag: `"${++version}"` };
        remoteEvents.set(request.url, event);
        result.afterRemoteWrite?.();
        if (lostCreate) { lostCreate = false; throw new Error('Response lost'); }
        return { status: 201, etag: event.etag };
      }
      if (!saved) return { status: 404 };
      if (request.method === 'GET') return { status: 200, text: saved.data, etag: saved.etag };
      if (request.etag !== saved.etag) return { status: 412 };
      if (request.method === 'PUT') {
        const updated = { ...saved, data: request.body, etag: `"${++version}"` };
        remoteEvents.set(request.url, updated);
        result.afterRemoteWrite?.();
        if (lostUpdate) { lostUpdate = false; throw new Error('Response lost'); }
        return { status: 204, etag: updated.etag };
      }
      remoteEvents.delete(request.url);
      result.afterRemoteWrite?.();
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
  const advance = (projects) => syncCalendarTransfers(store, dav, calendar, receive, undefined, projects);
  const sync = (projects) => syncCollection(store, dav, receive,
    (current, operations) => verifyCalendarDestinations(current, operations, calendar, dav, undefined, projects));
  const save = async (prepare) => {
    const current = await store.read();
    const next = prepare(current);
    assert.equal((await store.compareAndWrite(current.revision, next)).saved, true);
    return next;
  };
  if (!restored) await open(store, davAccount, files);
  const snapshot = () => ({ version, files, writes, remoteEvents: [...remoteEvents], cachedEvents: [...cachedEvents] });
  const result = { store, dav, calendar, files, queued, writes, snapshot, replaceFile, remoteEvents, cachedEvents, addEvent, advance, sync, save,
    hide: () => { calendar.account = { ...account, calendars: account.calendars.map((entry) => ({ ...entry, visible: false })) }; },
    failCreate: (value) => { failCreate = value; }, loseCreate: () => { lostCreate = true; }, loseDelete: () => { lostDelete = true; },
    loseListWrite: () => { lostListWrite = true; },
    loseUpdate: () => { lostUpdate = true; } };
  return result;
}

function projectService(f, restored) {
  const collection = 'fixture collection';
  const bytes = new Map(restored?.bytes);
  const writes = restored?.writes ?? [];
  let losePublish = false;
  const links = () => projectCalendarLinks([...bytes].map(([id, text]) => ({
    id, operation: decodeLinkOperation(`${id}.json`, text).operation,
  }))).links;
  const service = {
    collection,
    installationId: async () => undefined,
    async validateProjects(expected) {
      const { snapshot } = await f.store.read();
      const records = readRecords({ ...snapshot.collection, 'projects.txt': f.files['projects.txt'].text });
      for (const { project, tag } of expected) {
        const [live] = resolveTransferProjectIds(records, [project]);
        if (!live.tag || tag && tag !== live.tag) throw new Error('Project changed');
      }
    },
    async publish(entries) {
      for (const { id, text } of entries) {
        if (bytes.has(id)) assert.equal(bytes.get(id), text);
        else { bytes.set(id, text); writes.push(id); }
      }
      if (losePublish) { losePublish = false; throw new Error('Link write response lost'); }
    },
    async verify(entries) {
      for (const { id, text } of entries) {
        assert.equal(bytes.get(id), text);
        if (!links().some(({ additions }) => additions.includes(id))) throw new Error('Project link removed');
      }
    },
  };
  return { service, links, writes, snapshot: () => ({ bytes: [...bytes], writes }), losePublish: () => { losePublish = true; } };
}

export { account, collection, day, inbox, fixture, memoryJournal, projectService };
