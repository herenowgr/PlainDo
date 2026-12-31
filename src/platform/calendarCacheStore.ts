// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { emptyCalendarCache, withCurrentCalendarAddresses } from '../sync/caldav/offline.ts';
import type { CalendarCache } from '../sync/caldav/offline.ts';
import type { CalendarMove } from '../sync/caldav/moves.ts';
import type { CalendarDeletion, DeletionStore } from './calendarDeletion.ts';

type AccountCache = CalendarCache & { endpoint: string; username: string; cacheRevision?: number };
type Document = { format: 1; revision: number; accounts: AccountCache[]; moves?: CalendarMove[];
  deletions?: Record<string, CalendarDeletion[]> };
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
  const document = await updateDocument((current) => {
    const moves = edit(current.moves ?? [], (account) =>
      current.accounts.find((entry) => cacheKey(entry) === cacheKey(account)) ?? emptyCalendarCache);
    const deleting = (account: CacheAccount, url: string) =>
      current.deletions?.[cacheKey(account)]?.some(({ source }) => source.url === url);
    if (moves.some(({ origin, target, source, destination }) => deleting(origin, source.url) || deleting(target, destination.url))) {
      throw new Error('A deletion is pending for this event.');
    }
    return { ...current, moves };
  });
  return document.moves ?? [];
}

export function calendarCacheStore({ endpoint, username, calendars }: CacheAccount & Partial<Pick<CalendarAccount, 'calendars'>>): DeletionStore {
  const key = cacheKey({ endpoint, username });
  const matches = (entry: AccountCache) => entry.endpoint === endpoint && entry.username === username;
  let lastRead: { revision: number | null; raw: CalendarCache; cache: CalendarCache; cacheRevision?: number } | undefined;
  const cache = (document: Document | null) => {
    const revision = document?.revision ?? null;
    if (lastRead?.revision === revision) return lastRead.cache;
    const saved = document?.accounts.find(matches);
    if (lastRead && saved?.cacheRevision !== undefined && saved.cacheRevision === lastRead.cacheRevision) {
      lastRead.revision = revision;
      return lastRead.cache;
    }
    const raw = saved ?? emptyCalendarCache;
    const value = calendars ? withCurrentCalendarAddresses(raw, calendars) : raw;
    lastRead = { revision, raw, cache: value, cacheRevision: saved?.cacheRevision };
    return value;
  };
  const deletions = (document: Document | null) => document?.deletions?.[key] ?? [];
  function withDeletions(document: Document, updated: CalendarDeletion[]): Document {
    return { ...document, deletions: { ...document.deletions, [key]: updated } };
  }
  function checkMoves(document: Document, url?: string) {
    if (url && document.moves?.some(({ origin, target, source, destination }) =>
      (cacheKey(origin) === key && source.url === url) || (cacheKey(target) === key && destination.url === url))) {
      throw new Error('A move is pending for this event.');
    }
  }
  function withCache(document: Document, updated: CalendarCache) {
    return { ...document, accounts: [...document.accounts.filter((entry) => !matches(entry)),
      { ...updated, endpoint, username, cacheRevision: document.revision + 1 }] };
  }
  return {
    read: async () => cache(await readDocument()),
    readDeletions: async () => deletions(await readDocument()),
    async readWithDeletions() {
      const document = await readDocument();
      return { cache: cache(document), deletions: deletions(document) };
    },
    async updateDeletions(edit, url) {
      await updateDocument((document) => {
        checkMoves(document, url);
        const current = deletions(document);
        const updated = edit(current, cache(document));
        return updated === current ? document : withDeletions(document, updated);
      });
    },
    async queueDeletion(id, edit, url) {
      const document = await updateDocument((document) => {
        const deletion = deletions(document).find((item) => item.id === id && item.phase === 'held');
        if (!deletion) return document;
        checkMoves(document, url);
        const current = cache(document);
        const previousAttempt = current.changes.find(({ url }) => url === deletion.source.url)?.attempt;
        const updated = edit(current);
        const pending = updated.changes.some((entry) => entry.url === deletion.source.url);
        return withDeletions(withCache(document, updated), deletions(document).flatMap((item) =>
          item.id !== id ? [item] : pending ? [{ ...item, previousAttempt, phase: 'queued' }] : []));
      });
      return cache(document);
    },
    async resolveDeletion(url, choice, edit) {
      const document = await updateDocument((document) => {
        const updated = edit(cache(document));
        const remaining = deletions(document).flatMap((item) => item.source.url !== url ? [item]
          : choice === 'server' ? [] : [{ ...item, phase: 'queued' as const, previousAttempt: undefined }]);
        return withDeletions(withCache(document, updated), remaining);
      });
      return cache(document);
    },
    async update(edit, editingUrl) {
      const document = await updateDocument((document) => {
        checkMoves(document, editingUrl);
        if (editingUrl && deletions(document).some(({ source }) => source.url === editingUrl)) {
          throw new Error('A deletion is pending for this event.');
        }
        const current = cache(document);
        const updated = edit(current);
        return updated === lastRead?.raw ? document : withCache(document, updated);
      });
      return cache(document);
    },
  };
}
