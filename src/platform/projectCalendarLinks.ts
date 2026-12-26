// SPDX-License-Identifier: MIT
import type { DavAccount } from '../sync/webdav/types.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';
import { davTransport } from './webdav.ts';

const directory = '.gtd/project-calendar-links';
const maxBytes = 16 * 1024;
const maxEntries = 4096;
const identifier = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const unavailable = 'Could not access project calendar links.';

export type ProjectCalendarLinkListing =
  | { status: 200; ids: string[]; complete: true }
  | { status: 503; ids: string[]; complete: false };
export type ProjectCalendarLinkRead = { status: 200; text: string } | { status: 400 | 404 | 422 | 503 };
export type ProjectCalendarLinkCreate = { status: 201 | 400 | 412 | 503 };

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && identifier.test(value);
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxBytes && new TextEncoder().encode(value).length <= maxBytes;
}

function linkReply(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function listing(ids: unknown, complete: boolean): ProjectCalendarLinkListing {
  if (!Array.isArray(ids)) return { status: 503, ids: [], complete: false };
  const valid = Array.from(new Set(ids.slice(0, maxEntries).filter(validId))).sort();
  return complete && valid.length === ids.length ? { status: 200, ids: valid, complete: true }
    : { status: 503, ids: valid, complete: false };
}

function readReply(value: unknown): ProjectCalendarLinkRead {
  const { status, text, malformed } = linkReply(value);
  if (status === 200) {
    if (malformed === true) return { status: 422 };
    if (typeof text !== 'string') return { status: 503 };
    return validText(text) ? { status: 200, text } : { status: 422 };
  }
  if (status === 400 || status === 404 || status === 422) return { status };
  return { status: 503 };
}

async function projectDav(account: DavAccount, id?: string) {
  const { createDavClient } = await import('@plaindo/dav-core');
  const base = new URL(account.endpoint);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const metadata = new URL('.gtd/', base).href;
  const namespace = new URL(directory + '/', base).href;
  const operation = id ? new URL(`${id}.json`, namespace).href : undefined;
  let received: Record<string, unknown> = {};
  const dav = createDavClient(base.href, {
    fetch: async (target, init) => {
      const method = init?.method;
      const url = String(target);
      const file = (method === 'MKCOL' && url === metadata) ? '.gtd'
        : ((method === 'PROPFIND' || method === 'MKCOL') && url === namespace) ? directory
          : ((method === 'GET' || method === 'PUT') && url === operation) ? `${directory}/${id}.json` : undefined;
      if (!file) throw new Error(unavailable);
      const create = new Headers(init?.headers).get('If-None-Match') === '*';
      if (method === 'PUT' && (!create || !validText(init?.body))) throw new Error(unavailable);
      if (method === 'PROPFIND' && (new Headers(init?.headers).get('Depth') !== '1' || typeof init?.body !== 'string')) {
        throw new Error(unavailable);
      }
      received = linkReply(await invokeStoragePlugin<unknown>({
        action: 'projectCalendarLinkRequest', expected: account.endpoint, expectedUser: account.username, method, file,
        ...(method === 'PUT' || method === 'PROPFIND' ? { body: init?.body } : {}),
        ...(method === 'PUT' ? { create: true } : {}),
      }, unavailable));
      const { status, text } = received;
      if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599) throw new Error(unavailable);
      // Only Core's DAV listing parser needs the response body. Preserve native GET text without another decoding pass.
      return new Response(method === 'PROPFIND' && status === 207 && typeof text === 'string' ? text : null, { status });
    },
  });
  return { dav, metadata, namespace, operation, received: () => received };
}

async function listDavLinks(account: DavAccount): Promise<ProjectCalendarLinkListing> {
  const { dav, namespace, received } = await projectDav(account);
  try {
    const entries = await dav.list(namespace);
    const namespacePath = new URL(namespace).pathname;
    const candidates = entries.slice(0, maxEntries).flatMap(({ url, collection }) => {
      const rawName = new URL(url).pathname.replace(/\/$/u, '').slice(namespacePath.length);
      const name = decodeURIComponent(rawName);
      if (!/\.json$/iu.test(name)) return [];
      return [!collection && name === rawName && name.endsWith('.json') ? name.slice(0, -5) : undefined];
    });
    return listing(candidates, entries.length <= maxEntries);
  } catch (error) {
    // A missing child within HTTP 207 is an incomplete listing. Only a top-level 404 can mean a new namespace.
    if (received().status !== 404) throw error;
    const root = await davTransport(false, account)({ method: 'PROPFIND' });
    return listing([], root.status === 207 && root.collection === true);
  }
}

async function createDavLink(account: DavAccount, id: string, text: string): Promise<number> {
  const { dav, metadata, namespace, operation } = await projectDav(account, id);
  if (!operation) return 400;
  const submit = () => dav.create(operation, text, 'application/json; charset=utf-8');
  const first = await submit();
  if (first.status !== 404 && first.status !== 409) return first.status;
  // Providers typically report a missing parent as 409. 405 can mean another device created it first.
  for (const folder of [metadata, namespace]) {
    const { status } = await dav.makeCollection(folder);
    if (status !== 201 && status !== 405) return status;
  }
  return (await submit()).status;
}

/** Attach the operation store to the currently selected collection. The native side repeats account and path validation. */
export function projectCalendarLinksTransport(account: DavAccount, local: boolean) {
  const request = (action: string, fields: Record<string, unknown> = {}) =>
    invokeStoragePlugin<unknown>({ action, url: account.endpoint, local: true, ...fields }, unavailable);

  async function list(): Promise<ProjectCalendarLinkListing> {
    try {
      if (!local) return await listDavLinks(account);
      const response = linkReply(await request('listProjectCalendarLinkOperations'));
      if (response.status === 200 && response.complete === true) return listing(response.ids, true);
      if (response.status === 503 && response.complete === false) return listing(response.ids, false);
      return listing([], false);
    } catch { return listing([], false); }
  }

  async function read(id: string): Promise<ProjectCalendarLinkRead> {
    if (!validId(id)) return { status: 400 };
    try {
      if (local) return readReply(await request('readProjectCalendarLinkOperation', { id }));
      const { dav, operation, received } = await projectDav(account, id);
      if (!operation) return { status: 400 };
      await dav.get(operation);
      return readReply(received());
    } catch { return { status: 503 }; }
  }

  async function create(id: string, text: string): Promise<ProjectCalendarLinkCreate> {
    if (!validId(id) || !validText(text)) return { status: 400 };
    let status: unknown;
    try {
      status = local ? linkReply(await request('createProjectCalendarLinkOperation', { id, text })).status
        : await createDavLink(account, id, text);
    } catch { status = 503; }
    if (status === 201 || status === 400) return { status };
    // A duplicate or a missing/ambiguous reply proves nothing about which bytes were committed.
    const observed = await read(id);
    if (observed.status === 200) return { status: observed.text === text ? 201 : 412 };
    if (status === 412 && observed.status === 422) return { status: 412 };
    return { status: 503 };
  }

  return { list, read, create };
}
