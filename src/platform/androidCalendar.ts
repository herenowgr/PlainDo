// SPDX-License-Identifier: MIT
import { invoke, isTauri } from '@tauri-apps/api/core';
import { readTimeFormat } from './timeFormatPreference.ts';
import { androidEventData, androidEventFields, isAndroidDisplayReminder } from '../calendar/androidEvents.ts';
import type { AndroidEvent, AndroidEventTextChanges } from '../calendar/androidEvents.ts';
import { mergeDiscoveredCalendars } from '../calendar/calendars.ts';
import type { CalendarAccount, CalendarSettings } from '../calendar/calendars.ts';
import type { EventResource } from '../calendar/events.ts';
import { calendarEventUrl } from '../sync/caldav/events.ts';
import type { CalendarSnapshot, EventTransport } from '../sync/caldav/events.ts';

type DeviceCalendar = { id: number; identity: string; name: string | null; account: string | null; type: string; color: string | null;
  writable: boolean; visible: boolean; supportsEmailReminders?: boolean; maxReminders?: number };
type Permissions = { read: boolean; write: boolean };
type EventResponse = { status: number; event?: AndroidEvent; exceptions?: AndroidEvent[]; etag?: string };
const preferenceKey = 'plaindo-android-calendar';
const identityKey = 'plaindo-android-calendar-installation';
export const supportsAndroidCalendar = () => isTauri() && /Android/u.test(navigator.userAgent);

async function native<T>(payload: Record<string, unknown>) {
  try { return await invoke<T>('android_calendar_native', { payload }); }
  catch (error) { throw new Error(typeof error === 'string' ? error : 'Android Calendar is unavailable.'); }
}

function stored(): CalendarAccount | null {
  const raw = localStorage.getItem(preferenceKey);
  return raw ? JSON.parse(raw) as CalendarAccount : null;
}

function sourceId() {
  const existing = localStorage.getItem(identityKey);
  if (existing) return existing;
  const id = 'android-' + crypto.randomUUID();
  localStorage.setItem(identityKey, id);
  return id;
}

export function saveAndroidCalendar(account: CalendarAccount, settings: CalendarSettings = account) {
  const previous = stored();
  const saved = { ...account, ...settings, revision: crypto.randomUUID(),
    connectionId: previous?.connectionId ?? previous?.id ?? crypto.randomUUID() };
  localStorage.setItem(preferenceKey, JSON.stringify(saved));
  return saved;
}

export function disconnectAndroidCalendar() {
  localStorage.removeItem(preferenceKey);
}

export async function discoverAndroidCalendars(): Promise<CalendarAccount> {
  const id = sourceId();
  const endpoint = `https://${id}.android-calendar.invalid/`;
  const { calendars } = await native<{ calendars: DeviceCalendar[] }>({ action: 'calendars' });
  const saved = stored();
  const discovered = calendars.map((calendar) => ({
    url: new URL(`${calendar.id}/${calendar.identity}/`, endpoint).href,
    name: calendar.name || 'Calendar',
    sourceLabel: calendar.type === 'LOCAL' ? [calendar.account === 'PlainDo' ? null : calendar.account, 'On this device'].filter(Boolean).join(' · ')
      : [calendar.type === 'com.google' ? 'Google Calendar' : null, calendar.account, 'Android'].filter(Boolean).join(' · '),
    color: calendar.color ?? undefined,
    supportsEmailReminders: calendar.supportsEmailReminders,
    maxReminders: typeof calendar.maxReminders === 'number' && calendar.maxReminders >= 0 ? calendar.maxReminders : undefined,
    access: calendar.writable ? 'writable' as const : 'read-only' as const,
    visible: calendar.visible && !saved,
  }));
  // Carry over presentation preferences from the early Android flow, never a write bound only to a numeric ID.
  const rebased = new Map<string, string>();
  const legacyUrls = new Map(calendars.map((calendar, index) => [new URL(`${calendar.id}/`, endpoint).href, discovered[index]]));
  const preferences = saved?.calendars.map((entry) => {
    const match = legacyUrls.get(entry.url);
    if (match?.name !== entry.name || match.sourceLabel !== entry.sourceLabel) return entry;
    rebased.set(entry.url, match.url);
    return { ...entry, url: match.url };
  });
  return {
    id, endpoint, username: '', provider: 'android', revision: crypto.randomUUID(), connectionId: saved?.connectionId,
    ...mergeDiscoveredCalendars(discovered, saved && preferences ? {
      ...saved, calendars: preferences, defaultCalendar: rebased.get(saved.defaultCalendar ?? '') ?? saved.defaultCalendar,
    } : undefined),
  };
}

export const requestAndroidCalendarPermissions = () => native<Permissions>({ action: 'permission' });
export const openAndroidCalendarSettings = () => native({ action: 'settings' });
export const canPinCalendar = () => native<{ ok: boolean }>({ action: 'canPinCalendar' });
export const pinCalendar = () => native<{ ok: boolean }>({ action: 'pinCalendar' });
export const createAndroidCalendar = () => native<{ id: number }>({ action: 'createCalendar' });

export async function pickAndroidTime(title: string, value: string) {
  const [hour, minute] = value.slice(0, 5).split(':').map(Number);
  const choice = await native<{ hour?: number; minute?: number }>({ action: 'pickTime', title, hour, minute, twelveHour: readTimeFormat() === '12' });
  if (choice.hour === undefined || choice.minute === undefined) return;
  return [choice.hour, choice.minute].map((part) => String(part).padStart(2, '0')).join(':');
}

export async function loadAndroidCalendar() {
  if (!supportsAndroidCalendar()) return null;
  const saved = stored();
  if (!saved) return null;
  const { read } = await native<Permissions>({ action: 'status' });
  if (!read) return { ...saved, calendars: [], defaultCalendar: null };
  const account = await discoverAndroidCalendars();
  return JSON.stringify(account.calendars) === JSON.stringify(saved.calendars) && account.defaultCalendar === saved.defaultCalendar
    ? saved : account;
}

function deviceCalendar(account: CalendarAccount, url: string) {
  if (!account.calendars.some((calendar) => calendar.url === url)) throw new Error('This Android calendar is unavailable.');
  const address = /^\/(\d+)\/([0-9a-f]{32})\/$/u.exec(new URL(url).pathname);
  if (!address) throw new Error('Invalid Android calendar address.');
  return { calendar: Number(address[1]), identity: address[2] };
}

function requireConnection(account: CalendarAccount) {
  const connection = stored();
  if (!connection || connection.id !== account.id ||
      (connection.connectionId ?? connection.id) !== (account.connectionId ?? account.id)) {
    throw new Error('Android calendars were disconnected. Open Calendar again to reconnect.');
  }
}

export async function androidCalendarVersion(account: CalendarAccount) {
  requireConnection(account);
  const { version } = await native<{ version: string }>({ action: 'version' });
  return version;
}

export async function fetchAndroidEvents(account: CalendarAccount, calendar: string): Promise<CalendarSnapshot> {
  requireConnection(account);
  const { events } = await native<{ events: AndroidEvent[] }>({ action: 'events', ...deviceCalendar(account, calendar) });
  const incomplete: string[] = [];
  const exceptions = new Map<string, AndroidEvent[]>();
  for (const row of events) {
    if (row.originalInstanceTime === null) continue;
    const key = row.original_id ? `id:${row.original_id}` : `sync:${row.original_sync_id}`;
    const group = exceptions.get(key) ?? [];
    group.push(row);
    exceptions.set(key, group);
  }
  const resources: EventResource[] = [];
  for (const [index, row] of events.entries()) {
    // Let navigation and typing run between batches of imported events.
    if (index && index % 32 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (row.originalInstanceTime !== null || row.eventStatus === '2') continue;
    const url = calendarEventUrl(calendar, row.key);
    try {
      const related = [...(exceptions.get(`id:${row._id}`) ?? []),
        ...(row._sync_id ? exceptions.get(`sync:${row._sync_id}`) ?? [] : [])];
      resources.push({ url, calendar, etag: related.length
        ? `"${[row.etag, ...related.map(({ etag }) => etag).sort()].map((value) => value.slice(1, -1)).join(':')}"`
        : row.etag, data: androidEventData(row, related),
        restrictTransfer: row.hasExtendedProperties === '1' || !!row.eventColor || !row.reminders.every(isAndroidDisplayReminder) ||
          (row.accessLevel !== null && row.accessLevel !== '0') ||
          (row.availability !== null && row.availability !== '0') });
    } catch { incomplete.push(url); }
  }
  return incomplete.length ? Object.assign(resources, { incomplete }) : resources;
}

function androidEventKey(calendar: string, url: string) {
  const key = decodeURIComponent(new URL(url).pathname.split('/').at(-1)?.replace(/\.ics$/u, '') ?? '');
  if (calendarEventUrl(calendar, key) !== url) throw new Error('Invalid Android event address.');
  return key;
}

export async function patchAndroidEventText(account: CalendarAccount, source: EventResource, changes: AndroidEventTextChanges) {
  requireConnection(account);
  const { status, event, etag } = await native<EventResponse>({
    action: 'patchText', ...deviceCalendar(account, source.calendar),
    key: androidEventKey(source.calendar, source.url), etag: source.etag, event: changes,
  });
  if (status === 412) throw new Error('The event changed in Android Calendar. Reopen it before saving.');
  if (status === 403) throw new Error('Use your calendar app to edit this event.');
  if (status === 404) throw new Error('This event is no longer available.');
  if (status !== 200 || !event) throw new Error('Android Calendar could not save these changes.');
  if ((changes.title !== undefined && event.title !== changes.title) ||
      (changes.location !== undefined && (event.eventLocation ?? '') !== changes.location)) {
    throw new Error('Android Calendar returned different details. Reopen the event before saving.');
  }
  return { ...source, etag: etag ?? event.etag, data: androidEventData(event) };
}

export const androidEventTransport = (account: CalendarAccount): EventTransport => async (request) => {
  const { method, calendar, url } = request;
  if (method === 'PROPFIND') return { status: 501 };
  if (method === 'REPORT') throw new Error('Use Android Calendar to read this calendar.');
  const key = androidEventKey(calendar, url);
  requireConnection(account);
  const response = await native<EventResponse>({
    action: method === 'GET' ? 'get' : method === 'PUT' ? 'put' : 'delete',
    ...deviceCalendar(account, calendar), key, etag: request.etag,
    ...(method === 'PUT' ? { event: androidEventFields(request.body) } : {}),
  });
  const row = response.event;
  return { status: response.status, text: row ? androidEventData(row, response.exceptions) : undefined, etag: response.etag ?? row?.etag };
};
