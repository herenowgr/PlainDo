// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke } from '@tauri-apps/api/core';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { emptyCalendarCache, withCurrentCalendarAddresses } from '../sync/caldav/offline.ts';
import type { CalendarCache, CalendarCacheStore } from '../sync/caldav/offline.ts';
import type { CalendarMove } from '../sync/caldav/moves.ts';

type AccountCache = CalendarCache & { endpoint: string; username: string };
type Document = { format: 1; revision: number; accounts: AccountCache[]; moves?: CalendarMove[] };
type CacheAccount = Pick<CalendarAccount, 'endpoint' | 'username'>;
const operations = new Map<string, Promise<void>>();
const pausedWrites = new Set<string>();

const cacheKey = ({ endpoint, username }: CacheAccount) => JSON.stringify([endpoint, username]);
const writeKey = (account: CacheAccount, url: string) => JSON.stringify([cacheKey(account), url]);

export function withCalendarCache<T>(account: CacheAccount, task: () => Promise<T>): Promise<T> {
  const key = cacheKey(account);
  const result = (operations.get(key) ?? Promise.resolve()).then(task);
  const tail = result.then(() => undefined, () => undefined);
  operations.set(key, tail);
  void tail.then(() => { if (operations.get(key) === tail) operations.delete(key); });
  return result;
}

export function pauseCalendarWrite(account: CacheAccount, url: string) {
  const key = writeKey(account, url);
  pausedWrites.add(key);
  return () => { pausedWrites.delete(key); };
}

export const isCalendarWritePaused = (account: CacheAccount, url: string) => pausedWrites.has(writeKey(account, url));

async function readDocument(): Promise<Document | null> {
  const saved = await invoke<Document | null>('read_local_journal', { scope: 'caldav' });
  if (saved && (saved.moves !== undefined && !Array.isArray(saved.moves) || !Array.isArray(saved.accounts) || saved.accounts.some((entry) =>
    !Array.isArray(entry.calendars) || !Array.isArray(entry.resources) || !Array.isArray(entry.changes)))) {
    throw new Error('The saved calendar data could not be opened.');
  }
  return saved;
}

async function updateDocument(edit: (document: Document) => Document): Promise<Document> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const saved = await readDocument();
    const current: Document = saved ?? { format: 1, revision: -1, accounts: [] };
    const updated = edit(current);
    if (updated === current) return current;
    const next = { ...updated, revision: current.revision + 1 };
    const result = await invoke<{ saved: boolean }>('commit_local_journal', { scope: 'caldav', expected: saved?.revision ?? null, next });
    if (result.saved) return next;
  }
  throw new Error('Calendar storage changed repeatedly. Try again.');
}

export async function savedCalendarMoves() {
  return (await readDocument())?.moves ?? [];
}

export async function updateCalendarMoves(edit: (moves: CalendarMove[], cacheFor: (account: CacheAccount) => CalendarCache) => CalendarMove[]) {
  const document = await updateDocument((current) => ({ ...current, moves: edit(current.moves ?? [], (account) =>
    current.accounts.find((entry) => cacheKey(entry) === cacheKey(account)) ?? emptyCalendarCache) }));
  return document.moves ?? [];
}

export function calendarCacheStore({ endpoint, username, calendars }: CacheAccount & Partial<Pick<CalendarAccount, 'calendars'>>): CalendarCacheStore {
  const matches = (entry: AccountCache) => entry.endpoint === endpoint && entry.username === username;
  let lastRead: { revision: number | null; raw: CalendarCache; cache: CalendarCache } | undefined;
  const cache = (document: Document | null) => {
    const revision = document?.revision ?? null;
    if (lastRead?.revision === revision) return lastRead.cache;
    const raw = document?.accounts.find(matches) ?? emptyCalendarCache;
    const value = calendars ? withCurrentCalendarAddresses(raw, calendars) : raw;
    lastRead = { revision, raw, cache: value };
    return value;
  };
  return {
    read: async () => cache(await readDocument()),
    async update(edit, editingUrl) {
      const document = await updateDocument((document) => {
        if (editingUrl && document.moves?.some(({ source, destination }) =>
          source.url === editingUrl || destination.url === editingUrl)) throw new Error('A move is pending for this event.');
        const current = cache(document);
        const updated = edit(current);
        return updated === lastRead?.raw ? document
          : { ...document, accounts: [...document.accounts.filter((entry) => !matches(entry)), { ...updated, endpoint, username }] };
      });
      return cache(document);
    },
  };
}
