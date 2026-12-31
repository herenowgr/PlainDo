// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { androidEventTransport } from './androidCalendar.ts';
import { localEventTransport } from './localCalendar.ts';
import { calendarCollectionKey, calendarColorsInUse, mergeDiscoveredCalendars, updateCalendarSettings } from '../calendar/calendars.ts';
import type { CalendarAccount, CalendarCollection, CalendarSettings } from '../calendar/calendars.ts';
import { discoverCalendars, sameCalDavSite } from '../sync/caldav/discovery.ts';
import type { CalendarTransport } from '../sync/caldav/discovery.ts';
import type { EventTransport } from '../sync/caldav/events.ts';
import { clearCalDavRetry, withCalDavRetry } from './caldavRetry.ts';

type StoredAccount = { id?: string; broken?: boolean; endpoint?: string; username?: string; revision?: string; settings?: CalendarSettings };
type Saved = { id: string; revision: string };
type NativeDavResponse = { status: number; text?: string; location?: string; etag?: string; retryAfter?: string };

async function native<T>(payload: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>('caldav_native', { payload }); }
  catch (error) {
    const message = (error as { message?: unknown } | null)?.message;
    throw new Error(typeof message === 'string' ? message : typeof error === 'string' ? error : 'Could not reach CalDAV.');
  }
}

function account(stored: StoredAccount): CalendarAccount {
  if (!stored.id || !stored.endpoint || typeof stored.username !== 'string' || !stored.revision || !Array.isArray(stored.settings?.calendars)) {
    throw new Error('A saved calendar account could not be opened.');
  }
  const settings = updateCalendarSettings(stored.settings.calendars, stored.settings.defaultCalendar, stored.settings.defaultSelectedAt);
  return { ...settings, id: stored.id, endpoint: stored.endpoint, username: stored.username, revision: stored.revision };
}

/**
 * Every saved CalDAV account, in the order they were added. An entry that cannot be opened is listed apart by id,
 * so it can be removed while the other accounts keep working.
 */
export async function savedCalDavAccounts() {
  const { accounts } = await native<{ accounts?: StoredAccount[] }>({ action: 'list' });
  if (!Array.isArray(accounts)) throw new Error('The saved calendar accounts could not be opened.');
  const broken = accounts.flatMap((entry) => entry.broken && entry.id ? [entry.id] : []);
  return { accounts: accounts.filter((entry) => !entry.broken).map(account), broken };
}

export async function removeBrokenCalDavAccount(id: string) {
  const result = await native({ action: 'disconnect', id });
  clearCalDavRetry(id);
  return result;
}

const saved = ({ id, revision }: CalendarAccount): Saved => {
  if (!id) throw new Error('The saved calendar account changed. Open it again.');
  return { id, revision };
};

function fetchResponse({ status, text, location, etag, retryAfter }: NativeDavResponse) {
  const headers = new Headers();
  if (location) headers.set('Location', location);
  if (etag) headers.set('ETag', etag);
  if (retryAfter !== undefined) headers.set('Retry-After', retryAfter);
  return new Response(text ?? null, { status, headers });
}

function transport(endpoint: string, credentials: { candidate: string } | Saved,
  retryId = 'id' in credentials ? credentials.id : undefined): CalendarTransport {
  return async (request) => {
    const { createDavClient } = await import('@plaindo/dav-core');
    const client = createDavClient(endpoint, {
      allowOrigin: sameCalDavSite,
      fetch: async (target, init) => fetchResponse(await withCalDavRetry(retryId, () => native<NativeDavResponse>({
        ...credentials, action: 'propfind', url: String(target),
        depth: Number(new Headers(init?.headers).get('Depth')), body: init?.body,
      }))),
    });
    return client.calendarTransport(request);
  };
}

async function save(settings: CalendarSettings, target?: Saved, candidate?: string) {
  return account(await native<StoredAccount>({ action: 'save', ...target, candidate, settings: JSON.stringify(settings) }));
}

/** A calendar reached through two accounts would show its events twice: the account connected first keeps it. */
function withoutTaken(calendars: CalendarCollection[], others: readonly CalendarAccount[]) {
  const taken = new Set(others.flatMap((other) => other.calendars.map(({ url }) => calendarCollectionKey(url))));
  return calendars.filter(({ url }) => !taken.has(calendarCollectionKey(url)));
}

export async function connectCalendars(details: { url: string; username: string; password: string }, previous?: CalendarAccount,
  others: readonly CalendarAccount[] = [], pendingChanges = 0,
  select?: (settings: CalendarSettings) => Promise<CalendarSettings | null>) {
  const { endpoint, candidate } = await native<{ endpoint: string; candidate: string }>({ ...details, action: 'prepare' });
  try {
    if (others.some((other) => other.endpoint === endpoint && other.username === details.username.trim())) {
      throw new Error('This CalDAV account is already connected.');
    }
    const sameAccount = previous?.endpoint === endpoint && previous.username === details.username.trim();
    const discovered = await discoverCalendars(endpoint, transport(endpoint, { candidate }, sameAccount ? previous.id : undefined));
    const calendars = withoutTaken(discovered, others);
    if (discovered.length && !calendars.length) throw new Error('These calendars are already connected through another account.');
    // Waiting changes belong to the server and user name they were made with: they would no longer sync.
    if (previous && !sameAccount && pendingChanges > 0) {
      throw new Error('This account has calendar changes waiting to sync. Sync them first, or connect the other server with Add account.');
    }
    const discoveredSettings = mergeDiscoveredCalendars(calendars, sameAccount ? previous : undefined, calendarColorsInUse(others));
    const selected = select ? await select(discoveredSettings) : discoveredSettings;
    if (!selected) return selected;
    const connected = await save(selected, previous && saved(previous), candidate);
    if (previous?.id && !sameAccount) clearCalDavRetry(previous.id);
    return connected;
  } finally {
    await native({ candidate, action: 'cancel' }).catch(() => undefined);
  }
}

export async function refreshCalendars(current: CalendarAccount, others: readonly CalendarAccount[] = []) {
  const calendars = withoutTaken(await discoverCalendars(current.endpoint, transport(current.endpoint, saved(current))), others);
  return save(mergeDiscoveredCalendars(calendars, current, calendarColorsInUse(others)), saved(current));
}

export const saveCalendarSelection = (current: CalendarAccount, settings: CalendarSettings) => save(settings, saved(current));
export async function disconnectCalendars(current: CalendarAccount) {
  const target = saved(current);
  const result = await native({ action: 'disconnect', ...target });
  clearCalDavRetry(target.id);
  return result;
}
export const calendarEventTransport = (current: CalendarAccount): EventTransport =>
  current.provider === 'android' ? androidEventTransport(current)
    : current.provider === 'local' ? localEventTransport
      : async (request) => {
        const calendar = current.calendars.find(({ url }) =>
          calendarCollectionKey(url) === calendarCollectionKey(request.calendar))?.url ?? request.calendar;
        const url = (request.method === 'PROPFIND' || request.method === 'REPORT') && request.url === request.calendar
          ? calendar : request.url;
        const account = { action: 'event-request', ...saved(current), calendar };
        // Keep large reports and raw iCalendar reads on the native response path.
        if (request.method === 'REPORT' || request.method === 'GET') {
          return withCalDavRetry(account.id, () => native<NativeDavResponse>({ ...request, ...account, url }));
        }
        const { createDavClient } = await import('@plaindo/dav-core');
        const client = createDavClient(current.endpoint, {
          allowOrigin: sameCalDavSite,
          fetch: async (target, init) => {
            const headers = new Headers(init?.headers);
            return fetchResponse(await withCalDavRetry(account.id, () => native<NativeDavResponse>({
              ...account, url: String(target), method: init?.method, body: init?.body,
              create: headers.get('If-None-Match') === '*', etag: headers.get('If-Match') ?? undefined,
            })));
          },
        });
        return client.eventTransport({ ...request, calendar, url });
      };
