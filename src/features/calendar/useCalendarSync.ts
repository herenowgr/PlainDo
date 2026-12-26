// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { androidEventFields, canEditRestrictedAndroidText } from '../../calendar/androidEvents.ts';
import type { AndroidEventTextChanges } from '../../calendar/androidEvents.ts';
import { androidCalendarVersion, fetchAndroidEvents, patchAndroidEventText } from '../../platform/androidCalendar.ts';
import type { CalendarOccurrence, EventResource } from '../../calendar/events.ts';
import { calendarCacheStore, isCalendarWritePaused, savedCalendarMoves, withCalendarCache } from '../../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../../platform/caldav.ts';
import { CalendarDeletionChanged, enqueueCalendarDeletion, finishCalendarDeletions, holdCalendarDeletion, projectCalendarDeletions,
  projectsForCalendarDeletion, removeCalendarDeletion, trackCalendarDeletionWrites, undoCalendarDeletion, verifyDeletionCollection } from '../../platform/calendarDeletion.ts';
import type { CalendarDeletion, LinkedProjects } from '../../platform/calendarDeletion.ts';
import { queueProjectCalendarLinks } from '../../platform/projectCalendarLinkJournal.ts';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { useBackgroundSync } from '../../platform/backgroundSync.ts';
import { calDavRetryDeadline, calDavRetryMessage, watchCalDavRetry } from '../../platform/caldavRetry.ts';
import { calendarVersion, fetchCalendarChanges, fetchCalendarEvents } from '../../sync/caldav/events.ts';
import { emptyCalendarCache, flushCalendarChanges, queueCalendarEvent, refreshCalendarEventVersion, resolveCalendarConflict, syncCalendarCache } from '../../sync/caldav/offline.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';

type SyncState = { cache: CalendarCache; deletions: readonly CalendarDeletion[]; ready: boolean; busy: boolean; error: string; verifiedAt?: number;
  deletionError?: string };
const initial: SyncState = { cache: emptyCalendarCache, deletions: [], ready: false, busy: false, error: '' };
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
    verification: undefined as { cache: CalendarCache; at: number } | undefined,
    undoFocused: new Set<string>(),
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

  async function reload(verification?: number | null) {
    if (!session?.active) return;
    const request = ++session.read;
    const { cache, deletions } = await session.store.readWithDeletions();
    if (request !== session.read) return;
    if (verification !== undefined) session.verification = verification === null ? undefined : { cache, at: verification };
    const projected = projectCalendarDeletions(cache, deletions);
    update({
      cache: session.lastRefresh === undefined ? projected : { ...projected, lastRefresh: session.lastRefresh },
      deletions,
      ready: true,
      verifiedAt: session.verification?.cache === cache ? session.verification.at : undefined,
    });
  }

  function sync(repeat = false) {
    if (!session?.active) return;
    const account = session.account;
    const paused = () => !account.provider && !!account.id && calDavRetryDeadline(account.id) !== undefined;
    if (paused()) {
      if (!session.running) {
        update({ error: calDavRetryMessage });
        void reload().catch((failure) => update({ error: message(failure) }));
      }
      return;
    }
    const provider = calendarEventTransport(account);
    const transport = trackCalendarDeletionWrites(session.store, provider);
    let held = new Set<string>();
    const serialize = <T,>(task: () => Promise<T>) => withCalendarCache(account, async () => {
      held = new Set((await session.store.readDeletions()).filter(({ phase }) => phase === 'held').map(({ source }) => source.url));
      const result = await task();
      if (session.active && !paused()) await finishCalendarDeletions(session.store, provider, async (collection, operations) => {
        await queueProjectCalendarLinks(collection, operations);
        window.dispatchEvent(new Event('plaindo:calendar-link-operations'));
      });
      return result;
    });
    const canWrite = (url: string) => session.active && !paused() && !held.has(url) && !isCalendarWritePaused(account, url);
    if (session.running) {
      if (repeat) {
        session.again = true;
        // A save can send its queued change while an older read-only snapshot is still loading.
        void serialize(async () => {
          if (!session.active || paused()) return;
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
      let verifiedAt: number | null = null;
      try {
        await reload();
        if (!session.active) return;
        const refreshed = (at: number) => { session.lastRefresh = at; verifiedAt = at; };
        const fetchEvents = account.provider === 'android'
          ? (_transport: ReturnType<typeof calendarEventTransport>, calendar: string) => fetchAndroidEvents(account, calendar)
          : fetchCalendarEvents;
        const version = account.provider === 'android' ? () => androidCalendarVersion(account) : calendarVersion;
        const failures = await syncCalendarCache(session.store, account, transport, fetchEvents, version, refreshed,
          canWrite, serialize, () => session.active, undefined, account.provider ? undefined : fetchCalendarChanges);
        error = failures.join(' ');
      } catch (failure) { error = message(failure); }
      try { await reload(error ? null : verifiedAt); }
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
    const resumeAfterRetry = () => {
      if (document.hidden) return;
      if (session.running) session.again = true;
      else sync();
    };
    const stopRetry = !session.account.provider && session.account.id
      ? watchCalDavRetry(session.account.id, resumeAfterRetry) : undefined;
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
      stopRetry?.();
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
      window.clearInterval(timer);
    };
  }, [session]);

  useBackgroundSync(!!session, sync, () => !!session?.running);

  const heldUntil = Math.min(...state.deletions.filter(({ phase }) => phase === 'held').map(({ until }) => until));
  useEffect(() => {
    if (!session || !Number.isFinite(heldUntil)) return;
    let active = true;
    let timer: number | undefined;
    const expire = () => {
      void withCalendarCache(session.account, async () => {
        if (!session.active) return false;
        const now = Date.now();
        let queued = false;
        for (const deletion of await session.store.readDeletions()) {
          if (deletion.phase !== 'held' || deletion.until > now) continue;
          if (session.undoFocused.has(deletion.id) && !document.hidden) {
            await session.store.updateDeletions((current) => current.map((item) => item.id === deletion.id && item.phase === 'held'
              ? { ...item, until: now + undoNoticeTimeout() } : item));
          } else {
            try { await enqueueCalendarDeletion(session.store, session.account, deletion); queued = true; }
            catch (error) {
              if (!(error instanceof CalendarDeletionChanged)) throw error;
              await removeCalendarDeletion(session.store, deletion.id);
              update({ deletionError: message(error) });
            }
          }
        }
        return queued;
      }).then(async (queued) => {
        await reload();
        if (queued) sync(true);
      }).catch((failure) => {
        update({ deletionError: message(failure) });
        if (active) timer = window.setTimeout(expire, 1000);
      });
    };
    timer = window.setTimeout(expire, Math.max(0, heldUntil - Date.now()));
    return () => { active = false; window.clearTimeout(timer); };
  }, [session, heldUntil, state.deletions]);

  function prepareDelete(event: CalendarOccurrence, scope: 'series' | 'instance') {
    if (!session?.active) return Promise.reject(new Error('Open the calendar again before deleting.'));
    return projectsForCalendarDeletion(event, scope, session.account);
  }

  async function deleteEvent(event: CalendarOccurrence, scope: 'series' | 'instance', linked: LinkedProjects) {
    if (!session?.active) throw new Error('Open the calendar again before deleting.');
    await withCalendarCache(session.account, async () => {
      await verifyDeletionCollection(linked);
      if (!session.active) throw new Error('Open the calendar again before deleting.');
      await holdCalendarDeletion(session.store, session.account, event, scope, linked, Date.now() + undoNoticeTimeout());
    });
    update({ deletionError: undefined });
    await reload().catch((error) => update({ deletionError: message(error) }));
  }

  async function undoDelete(id: string) {
    if (!session?.active) return;
    try {
      await withCalendarCache(session.account, () => undoCalendarDeletion(session.store, id));
      session.undoFocused.delete(id);
      await reload();
      sync(true);
    } catch (error) { update({ deletionError: message(error) }); }
  }

  function holdDeleteUndo(id: string, held: boolean) {
    if (held) session?.undoFocused.add(id);
    else session?.undoFocused.delete(id);
  }

  async function save(entry: Parameters<typeof queueCalendarEvent>[2]) {
    if (!session?.active) throw new Error('Open the calendar again before saving.');
    if (session.account.provider === 'android' && entry.data) androidEventFields(entry.data);
    await queueCalendarEvent(session.store, session.account, entry);
    // The local write has committed. An interrupted read can be recovered by the next sync.
    await reload().catch((error) => update({ error: message(error) }));
    sync(true);
  }

  async function saveEventText(event: CalendarOccurrence, changes: AndroidEventTextChanges) {
    if (!session?.active) throw new Error('Open the calendar again before saving.');
    const { account, store } = session;
    const source = event.source;
    const calendar = account.calendars.find(({ url }) => url === source.calendar);
    if (account.provider !== 'android' || !canEditRestrictedAndroidText(event, calendar)) {
      throw new Error('Use your calendar app to edit this event.');
    }
    const sameVersion = (entry: EventResource) => entry.url === source.url &&
      entry.calendar === source.calendar && entry.etag === source.etag && entry.data === source.data;
    try {
      await withCalendarCache(account, async () => {
        const [cache, moves] = await Promise.all([store.read(), savedCalendarMoves()]);
        if (!session.active || isCalendarWritePaused(account, source.url) ||
            moves.some((move) => move.source.url === source.url || move.destination.url === source.url) ||
            cache.changes.some(({ url }) => url === source.url) || !cache.resources.some(sameVersion)) {
          throw new Error('The event changed. Reopen it before saving.');
        }
        const saved = await patchAndroidEventText(account, source, changes);
        if (!session.active) return;
        // The provider write has committed. A fresh sync can repair a failed cache write.
        await store.update((current) => current.resources.some(sameVersion)
          ? { ...current, resources: current.resources.map((entry) => sameVersion(entry) ? saved : entry) }
          : current, source.url).catch((error) => update({ error: message(error) }));
        await reload().catch((error) => update({ error: message(error) }));
      });
    } finally { sync(true); }
  }

  async function resolve(url: string, id: string, choice: 'server' | 'device') {
    if (!session?.active) throw new Error('Open the calendar again before resolving the conflict.');
    await withCalendarCache(session.account, () => resolveCalendarConflict({
      read: session.store.read,
      update: (edit) => session.store.resolveDeletion(url, choice, edit),
    }, session.account, url, id, choice));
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

  return { ...state, sync: () => sync(true), save, saveEventText, resolve, refreshVersion, reloadCache: reload,
    prepareDelete, deleteEvent, undoDelete, holdDeleteUndo };
}

export type CalendarSync = ReturnType<typeof useCalendarSync>;
