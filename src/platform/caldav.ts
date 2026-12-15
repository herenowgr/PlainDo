// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke } from '@tauri-apps/api/core';
import { androidEventTransport } from './androidCalendar.ts';
import { localEventTransport } from './localCalendar.ts';
import { calendarCollectionKey, calendarColorsInUse, mergeDiscoveredCalendars, updateCalendarSettings } from '../calendar/calendars.ts';
import type { CalendarAccount, CalendarCollection, CalendarSettings } from '../calendar/calendars.ts';
import { discoverCalendars } from '../sync/caldav/discovery.ts';
import type { CalendarTransport } from '../sync/caldav/discovery.ts';
import type { EventTransport } from '../sync/caldav/events.ts';

type StoredAccount = { id?: string; broken?: boolean; endpoint?: string; username?: string; revision?: string; settings?: CalendarSettings };
type Saved = { id: string; revision: string };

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

export const removeBrokenCalDavAccount = (id: string) => native({ action: 'disconnect', id });

const saved = ({ id, revision }: CalendarAccount): Saved => {
  if (!id) throw new Error('The saved calendar account changed. Open it again.');
  return { id, revision };
};

function transport(credentials: { candidate: string } | Saved): CalendarTransport {
  return (request) => native({ ...request, ...credentials, action: 'propfind' });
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
    const discovered = await discoverCalendars(endpoint, transport({ candidate }));
    const calendars = withoutTaken(discovered, others);
    if (discovered.length && !calendars.length) throw new Error('These calendars are already connected through another account.');
    const sameAccount = previous?.endpoint === endpoint && previous.username === details.username.trim();
    // Waiting changes belong to the server and user name they were made with: they would no longer sync.
    if (previous && !sameAccount && pendingChanges > 0) {
      throw new Error('This account has calendar changes waiting to sync. Sync them first, or connect the other server with Add account.');
    }
    const discoveredSettings = mergeDiscoveredCalendars(calendars, sameAccount ? previous : undefined, calendarColorsInUse(others));
    const selected = select ? await select(discoveredSettings) : discoveredSettings;
    return selected && await save(selected, previous && saved(previous), candidate);
  } finally {
    await native({ candidate, action: 'cancel' }).catch(() => undefined);
  }
}

export async function refreshCalendars(current: CalendarAccount, others: readonly CalendarAccount[] = []) {
  const calendars = withoutTaken(await discoverCalendars(current.endpoint, transport(saved(current))), others);
  return save(mergeDiscoveredCalendars(calendars, current, calendarColorsInUse(others)), saved(current));
}

export const saveCalendarSelection = (current: CalendarAccount, settings: CalendarSettings) => save(settings, saved(current));
export const disconnectCalendars = (current: CalendarAccount) => native({ action: 'disconnect', ...saved(current) });
export const calendarEventTransport = (current: CalendarAccount): EventTransport =>
  current.provider === 'android' ? androidEventTransport(current)
    : current.provider === 'local' ? localEventTransport
      : (request) => {
        const calendar = current.calendars.find(({ url }) =>
          calendarCollectionKey(url) === calendarCollectionKey(request.calendar))?.url ?? request.calendar;
        const url = (request.method === 'PROPFIND' || request.method === 'REPORT') && request.url === request.calendar
          ? calendar : request.url;
        return native({ ...request, calendar, url, action: 'event-request', ...saved(current) });
      };
