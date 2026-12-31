// Two simulated devices, each with its own App journal, against a loopback HTTP WebDAV server.
// Requests pass through the installed @plaindo/dav-core client, as in src/platform/webdav.ts. Synthetic data only.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createDavClient, DavHttpError } from '@plaindo/dav-core';
import { collectionFiles } from '../../src/core/models/document.ts';
import { decodeJournal, journalChange } from '../../src/repository/localJournal.ts';
import { syncCalendarCache } from '../../src/sync/caldav/offline.ts';
import { calendarVersion } from '../../src/sync/caldav/events.ts';
import { syncCalendarTransfers, verifyCalendarDestinations } from '../../src/sync/calendarTransfers.ts';
import { inspectCollection } from '../../src/sync/webdav/client.ts';
import { openDavJournal } from '../../src/sync/webdav/openCollection.ts';
import { syncCollection } from '../../src/sync/webdav/sync.ts';

export const day = '2026-12-21';

async function startServer(seed = {}, options = {}) {
  const files = new Map();
  const log = [];
  let version = 0;
  const state = { files, log, options, hook: undefined };
  // ETag kinds: unique per write (default), or "coarse" = second + size, as servers using mtime do.
  const tag = (text) => options.etag === 'coarse' ? `"${options.clock?.() ?? 0}-${Buffer.byteLength(text)}"` : `"v${++version}"`;
  state.write = (name, text) => files.set(name, { text, etag: tag(text) });
  state.text = (name) => files.get(name)?.text;
  for (const name of collectionFiles) state.write(name, seed[name] ?? '');
  // Minimal CalDAV: calendar-query, calendar-multiget, ctag, and conditional GET/PUT/DELETE of events.
  const events = new Map();
  let ctag = 0;
  state.events = events;
  state.writeEvent = (path, text) => { ctag++; events.set(path, { text, etag: tag(text) }); };
  const xml = (value) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  function calendar(request, entry, body, answer) {
    const path = new URL(request.url, 'http://x').pathname;
    entry.name = path;
    const old = events.get(path);
    const multi = (rows) => answer(207, { 'Content-Type': 'application/xml' }, '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" ' +
      `xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${rows}</d:multistatus>`);
    const ok = '<d:status>HTTP/1.1 200 OK</d:status>';
    if (request.method === 'PROPFIND') return multi(`<d:response><d:href>${path}</d:href><d:propstat><d:prop><cs:getctag>${ctag}</cs:getctag></d:prop>${ok}</d:propstat></d:response>`);
    if (request.method === 'REPORT') {
      const wanted = [...body.matchAll(/<d:href>([^<]+)<\/d:href>/gu)].map(([, href]) => href);
      return multi([...events].filter(([href]) => href.startsWith(path) && (!wanted.length || wanted.includes(href))).map(([href, { text, etag }]) =>
        `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${xml(etag)}</d:getetag><c:calendar-data>${xml(text)}</c:calendar-data></d:prop>${ok}</d:propstat></d:response>`).join(''));
    }
    if (request.method === 'GET') return old ? answer(200, { ETag: old.etag }, old.text) : answer(404);
    if (!options.ignoreConditions && ((entry.ifNoneMatch === '*' && old) || (entry.ifMatch !== undefined && entry.ifMatch !== old?.etag && (old || request.method === 'PUT')))) return answer(412);
    if (request.method === 'DELETE') { if (!old) return answer(404); events.delete(path); ctag++; return answer(204); }
    if (request.method === 'PUT') { state.writeEvent(path, body); return answer(old ? 204 : 201, { ETag: events.get(path).etag }); }
    answer(405);
  }
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname.replace(/^\/gtd\//u, ''));
    const entry = { device: request.headers['x-device'], method: request.method, name, body,
      ifMatch: request.headers['if-match'], ifNoneMatch: request.headers['if-none-match'] };
    const fault = await state.hook?.(entry);
    if (fault === 'drop-before') { request.socket.destroy(); return; }
    const answer = (status, headers = {}, text) => {
      entry.status = status; log.push(entry);
      if (fault === 'drop-after') { request.socket.destroy(); return; }
      response.writeHead(status, headers); response.end(text);
    };
    if (typeof fault === 'number') return answer(fault);
    if (new URL(request.url, 'http://x').pathname.startsWith('/cal/')) return calendar(request, entry, body, answer);
    const old = files.get(name);
    if (request.method === 'PROPFIND') return answer(207, { 'Content-Type': 'application/xml' },
      '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/gtd/</d:href><d:propstat><d:prop>' +
      '<d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>');
    if (request.method === 'GET') return !old ? answer(404)
      : entry.ifNoneMatch === old.etag ? answer(304, { ETag: old.etag }) : answer(200, { ETag: old.etag }, old.text);
    if (request.method === 'PUT') {
      if (!options.ignoreConditions && ((entry.ifNoneMatch === '*' && old) ||
        (entry.ifMatch !== undefined && entry.ifMatch !== old?.etag))) return answer(412);
      state.write(name, body);
      return answer(old ? 204 : 201, { ETag: files.get(name).etag });
    }
    answer(405);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.endpoint = `http://127.0.0.1:${server.address().port}/gtd/`;
  state.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return state;
}

// Mirrors davTransport in src/platform/webdav.ts, with fetch in place of the native plugin.
function transportFor(endpoint, device) {
  const client = (headers) => createDavClient(endpoint, { headers: { 'X-Device': device, ...headers }, fetch });
  return async (request) => {
    if (request.method === 'PROPFIND') {
      try { const { collection, etag } = await client().stat(endpoint); return { status: 207, collection, etag }; }
      catch (error) { if (error instanceof DavHttpError) return { status: error.status }; throw error; }
    }
    const url = new URL(request.file, endpoint).href;
    if (request.method === 'GET') {
      const response = await client(request.etag ? { 'If-None-Match': request.etag } : {}).get(url);
      return { status: response.status, etag: response.headers.get('ETag') ?? undefined,
        text: response.status === 200 ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer()) : undefined };
    }
    const response = 'create' in request ? await client().create(url, request.body, 'text/plain; charset=utf-8')
      : await client().update(url, request.body, 'text/plain; charset=utf-8', request.etag);
    await response.body?.cancel();
    return { status: response.status, etag: response.headers.get('ETag') ?? undefined };
  };
}

export async function connect(server, name) {
  let head = null;
  const read = () => decodeJournal(JSON.parse(head ?? 'null'));
  const store = {
    read: async () => read(),
    async compareAndWrite(expected, next) {
      const current = read();
      if ((current?.revision ?? null) !== expected) return { saved: false, current };
      decodeJournal(next);
      head = JSON.stringify(next);
      return { saved: true, current: read() };
    },
  };
  const transport = transportFor(server.endpoint, name);
  const { files } = await inspectCollection(transport);
  await openDavJournal(store, { endpoint: server.endpoint, username: name }, files);
  // Calendar side: same modules as useCalendarSync and WebDavApp, with an in-memory cache store.
  const origin = new URL(server.endpoint).origin;
  const calendars = ['work', 'home'].map((id) => ({ url: `${origin}/cal/${id}/`, name: id, access: 'writable', visible: true }));
  const account = { endpoint: `${origin}/cal/`, username: name, revision: '1', calendars };
  let cache = { calendars: [], resources: [], changes: [] };
  const cacheStore = { read: async () => cache, update: async (edit) => (cache = structuredClone(edit(cache))) };
  const eventTransport = createDavClient(account.endpoint, { headers: { 'X-Device': name }, fetch }).eventTransport;
  const side = {
    account, transport: eventTransport, readCache: cacheStore.read, serialize: (task) => task(), refresh() {},
    async storeReceipt(url, event) { await cacheStore.update((c) => ({ ...c, resources: [...c.resources.filter((r) => r.url !== url), ...(event ? [event] : [])] })); },
  };
  return {
    account, side, cacheStore, calendars,
    syncEvents: () => syncCalendarCache(cacheStore, account, eventTransport, undefined, calendarVersion),
    syncLists: () => syncCollection(store, transport, () => {}, (journal, operations) => verifyCalendarDestinations(journal, operations, side, transport)),
    advanceTransfers: () => syncCalendarTransfers(store, transport, side, () => {}),
    async begin(prepare) { const current = read(); if (!(await store.compareAndWrite(current.revision, prepare(current))).saved) throw new Error('Journal race'); },
    name, store, transport, read,
    async edit(change, kind = 'edit') {
      for (;;) {
        const current = read();
        const collection = change(current.snapshot.collection);
        if (collection === current.snapshot.collection) return;
        const undo = { collection: current.snapshot.collection, message: 'Test' };
        if ((await store.compareAndWrite(current.revision, journalChange(current, { ...current.snapshot, collection, undo }, kind))).saved) return;
      }
    },
    sync: () => syncCollection(store, transport),
    /** Undefined after a complete sync, otherwise the error message. */
    async trySync() { try { await syncCollection(store, transport); } catch (error) { return error.message; } },
    status() {
      const { pending, webdav } = read();
      return { pending: pending.length, conflict: webdav.conflict?.file, uncertain: webdav.conflict?.uncertainMove };
    },
  };
}

export async function pair(seed, options) {
  const server = await startServer(seed, options);
  return { server, a: await connect(server, 'A'), b: await connect(server, 'B') };
}

export const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
