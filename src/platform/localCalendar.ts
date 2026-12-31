// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { settleProjectCalendarInstallation } from '../application/projectCalendarIdentity.ts';
import { updateCalendarSettings } from '../calendar/calendars.ts';
import type { CalendarAccount, CalendarSettings } from '../calendar/calendars.ts';
import type { EventTransport } from '../sync/caldav/events.ts';

const scope = 'local-calendar';
const endpoint = 'https://local-calendar.invalid/';
const primary = `${endpoint}personal/`;
type LocalEvent = { etag: string; data: string };
/** `installation` scopes Project–calendar links. Older journals and backups lack it; format 1 stays readable. */
type Stored = { format: 1; revision: number; preferences: CalendarSettings; events: Record<string, LocalEvent>; installation?: string };

const read = () => invoke<Stored | null>('read_local_journal', { scope });
async function write(
  current: Stored | null, preferences: CalendarSettings, events: Record<string, LocalEvent>,
  installation = current?.installation,
) {
  const expected = current?.revision ?? null;
  const next: Stored = { format: 1, revision: (expected ?? -1) + 1, preferences, events };
  // Every save keeps the identity, so a later backup carries it.
  if (installation !== undefined) next.installation = installation;
  const result = await invoke<{ saved: boolean }>('commit_local_journal', { scope, expected, next });
  return result.saved ? next : null;
}

/**
 * Returns the Local calendar identity for Project–calendar links, storing it in the journal on first use.
 * Returns undefined when this installation has no Local calendar.
 */
export async function localCalendarInstallationId(): Promise<string | undefined> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const stored = await read();
    if (!stored) return undefined;
    const { id, persist } = settleProjectCalendarInstallation(stored.installation);
    if (!persist || await write(stored, stored.preferences, stored.events, id)) return id;
  }
  throw new Error('The local calendar changed while saving. Try again.');
}

export async function readLocalCalendarInstallationId(): Promise<string | undefined> {
  const stored = await read();
  return stored ? settleProjectCalendarInstallation(stored.installation).id : undefined;
}

const account = ({ preferences }: Stored): CalendarAccount => ({
  id: scope, provider: 'local', endpoint, username: '', revision: JSON.stringify(preferences), ...preferences,
});

export async function savedLocalCalendar() {
  const stored = await read();
  return stored ? account(stored) : null;
}

export async function enableLocalCalendar() {
  const stored = await read();
  if (stored) return account(stored);
  const preferences = updateCalendarSettings([{ url: primary, name: 'Local calendar', access: 'writable', visible: true }], primary);
  const result = await write(null, preferences, {}, settleProjectCalendarInstallation(undefined).id) ?? await read();
  if (!result) throw new Error('The local calendar could not be created.');
  return account(result);
}

export async function saveLocalCalendar(settings: CalendarSettings) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const stored = await read();
    if (!stored) throw new Error('Open the local calendar again.');
    const result = await write(stored, settings, stored.events);
    if (result) return account(result);
  }
  throw new Error('The local calendar preferences changed. Try again.');
}

const xml = (value: string) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/\r/gu, '&#13;');
const wrap = (content: string) => '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' + content + '</d:multistatus>';
const entry = (url: string, properties: string) => '<d:response><d:href>' + xml(url) + '</d:href><d:propstat><d:prop>' +
  properties + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';

export const localEventTransport: EventTransport = async (request) => {
  if (request.calendar !== primary) throw new Error('Unknown local calendar.');
  const target = new URL(request.url);
  if (target.origin !== new URL(primary).origin || target.username || target.password || target.search || target.hash) {
    throw new Error('Invalid local event address.');
  }
  const { method } = request;
  if (method === 'PROPFIND' || method === 'REPORT') {
    if (target.href !== primary) throw new Error('Invalid local calendar address.');
    const stored = await read();
    if (!stored) return { status: 404 };
    if (method === 'PROPFIND') return { status: 207, text: wrap(entry(primary, `<d:sync-token>${stored.revision}</d:sync-token>`)) };
    return { status: 207, text: wrap(Object.entries(stored.events).map(([url, { etag, data }]) =>
      entry(url, `<d:getetag>${xml(etag)}</d:getetag><c:calendar-data>${xml(data)}</c:calendar-data>`)).join('')) };
  }
  if (!target.href.startsWith(primary) || !/^[^/]+\.ics$/u.test(target.href.slice(primary.length))) {
    throw new Error('Invalid local event address.');
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const stored = await read();
    if (!stored) return { status: 404 };
    const existing = stored.events[target.href];
    if (method === 'GET') return existing ? { status: 200, text: existing.data, etag: existing.etag } : { status: 404 };
    const create = method === 'PUT' && !!request.create;
    if (create ? !!existing : !existing || existing.etag !== request.etag) return { status: 412 };
    const events = { ...stored.events };
    if (method === 'DELETE') delete events[target.href];
    else if ('body' in request) events[target.href] = { etag: `"${crypto.randomUUID()}"`, data: request.body };
    if (await write(stored, stored.preferences, events)) {
      return { status: method === 'DELETE' ? 204 : create ? 201 : 204, etag: events[target.href]?.etag };
    }
  }
  throw new Error('The local calendar changed while saving. Try again.');
};
