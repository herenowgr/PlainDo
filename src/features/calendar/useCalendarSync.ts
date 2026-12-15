// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { androidEventFields } from '../../calendar/androidEvents.ts';
import { androidCalendarVersion, fetchAndroidEvents } from '../../platform/androidCalendar.ts';
import type { EventResource } from '../../calendar/events.ts';
import { calendarCacheStore, isCalendarWritePaused, withCalendarCache } from '../../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../../platform/caldav.ts';
import { calendarVersion, fetchCalendarChanges, fetchCalendarEvents } from '../../sync/caldav/events.ts';
import { emptyCalendarCache, flushCalendarChanges, queueCalendarEvent, refreshCalendarEventVersion, resolveCalendarConflict, syncCalendarCache } from '../../sync/caldav/offline.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';

type SyncState = { cache: CalendarCache; ready: boolean; busy: boolean; error: string };
const initial: SyncState = { cache: emptyCalendarCache, ready: false, busy: false, error: '' };
const message = (error: unknown) => error instanceof Error ? error.message : 'Calendar sync failed.';
const scopeFor = ({ endpoint, username }: CalendarAccount) => JSON.stringify([endpoint, username]);

function onlyHidesCalendars(previous: CalendarAccount | null, current: CalendarAccount) {
  if (!previous || scopeFor(previous) !== scopeFor(current) || previous.calendars.length !== current.calendars.length) return false;
  const visibleBefore = new Set(previous.calendars.filter(({ visible }) => visible).map(({ url }) => url));
  const visibleNow = current.calendars.filter(({ visible }) => visible);
  return visibleNow.length < visibleBefore.size && visibleNow.every(({ url }) => visibleBefore.has(url));
}

export function useCalendarSync(account: CalendarAccount | null | undefined) {
  const [view, setView] = useState<{ scope: string; revision: string; state: SyncState }>();
  const previousAccount = useRef<CalendarAccount | null>(null);
  const session = useMemo(() => account && {
    account, scope: scopeFor(account),
    store: calendarCacheStore(account), active: false, running: false, again: false, read: 0,
    lastRefresh: undefined as number | undefined,
  }, [account]);
  const cachedState = view && view.scope === session?.scope ? view.state : initial;
  const state = view?.revision === session?.account.revision ? cachedState
    : { ...initial, cache: cachedState.cache, ready: cachedState.ready };

  function update(patch: Partial<SyncState>) {
    if (!session?.active) return;
    const revision = session.account.revision;
    const scope = session.scope;
    setView((current) => {
      if (!session.active) return current;
      const base = current?.scope !== scope ? initial : current.revision === revision ? current.state
        : { ...initial, cache: current.state.cache, ready: current.state.ready };
      return { scope, revision, state: { ...base, ...patch } };
    });
  }

  async function reload() {
    if (!session?.active) return;
    const request = ++session.read;
    const cache = await session.store.read();
    if (request === session.read) update({
      cache: session.lastRefresh === undefined ? cache : { ...cache, lastRefresh: session.lastRefresh },
      ready: true,
    });
  }

  function sync(repeat = false) {
    if (!session?.active) return;
    const account = session.account;
    const transport = calendarEventTransport(account);
    const serialize = <T,>(task: () => Promise<T>) => withCalendarCache(account, task);
    const canWrite = (url: string) => session.active && !isCalendarWritePaused(account, url);
    if (session.running) {
      if (repeat) {
        session.again = true;
        // A save can send its queued change while an older read-only snapshot is still loading.
        void serialize(async () => {
          if (!session.active) return;
          const { errors } = await flushCalendarChanges(session.store, account, transport, canWrite);
          await reload();
          if (errors.size) update({ error: [...errors].join(' ') });
        }).catch((failure) => update({ error: message(failure) }));
      }
      return;
    }
    session.running = true;
    update({ busy: true });
    void (async () => {
      if (!session.active) return;
      let error = '';
      try {
        await reload();
        if (!session.active) return;
        const refreshed = (at: number) => { session.lastRefresh = at; };
        const fetchEvents = account.provider === 'android'
          ? (_transport: ReturnType<typeof calendarEventTransport>, calendar: string) => fetchAndroidEvents(account, calendar)
          : fetchCalendarEvents;
        const version = account.provider === 'android' ? () => androidCalendarVersion(account) : calendarVersion;
        const failures = await syncCalendarCache(session.store, account, transport, fetchEvents, version, refreshed,
          canWrite, serialize, () => session.active, undefined, account.provider ? undefined : fetchCalendarChanges);
        error = failures.join(' ');
      } catch (failure) { error = message(failure); }
      try { await reload(); }
      catch (failure) { error = message(failure); }
      update({ error, busy: false });
    })().finally(() => {
      session.running = false;
      if (session.again) {
        session.again = false;
        sync();
      }
    });
  }

  useEffect(() => {
    const previous = previousAccount.current;
    previousAccount.current = session?.account ?? null;
    if (!session) return;
    session.active = true;
    const resume = () => { if (!document.hidden) sync(); };
    // A CalDAV account just added from a dialog starts syncing even during a visibility transition.
    if (!previous && session.account.provider !== 'android') sync();
    else if (onlyHidesCalendars(previous, session.account)) void reload().catch((failure) => update({ error: message(failure) }));
    else resume();
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    const timer = window.setInterval(resume, 60_000);
    return () => {
      session.active = false;
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
      window.clearInterval(timer);
    };
  }, [session]);

  async function save(entry: Parameters<typeof queueCalendarEvent>[2]) {
    if (!session?.active) throw new Error('Open the calendar again before saving.');
    if (session.account.provider === 'android' && entry.data) androidEventFields(entry.data);
    await queueCalendarEvent(session.store, session.account, entry);
    // The local write has committed. An interrupted read can be recovered by the next sync.
    await reload().catch((error) => update({ error: message(error) }));
    sync(true);
  }

  async function resolve(url: string, id: string, choice: 'server' | 'device') {
    if (!session?.active) throw new Error('Open the calendar again before resolving the conflict.');
    await resolveCalendarConflict(session.store, session.account, url, id, choice);
    await reload().catch((error) => update({ error: message(error) }));
    sync(true);
  }

  function refreshVersion(source: EventResource) {
    if (!session?.active) return Promise.reject(new Error('Reconnect the calendar before editing.'));
    return withCalendarCache(session.account, async () => {
      if (!session?.active) throw new Error('Reconnect the calendar before editing.');
      const account = session.account;
      const transport = calendarEventTransport(account);
      const resource = await refreshCalendarEventVersion(session.store, account, transport, source);
      if (!session.active) throw new Error('The calendar connection changed. Open the event again.');
      await reload();
      return resource;
    });
  }

  return { ...state, sync: () => sync(true), save, resolve, refreshVersion, reloadCache: reload };
}

export type CalendarSync = ReturnType<typeof useCalendarSync>;
