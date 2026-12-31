// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, useState } from 'react';
import { watchCalendarRefresh } from './calendarRefresh.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { AndroidEventTextChanges } from '../../calendar/androidEvents.ts';
import type { CalendarOccurrence, EventResource } from '../../calendar/events.ts';
import { calendarCacheStore } from '../../platform/calendarCacheStore.ts';
import type { CalendarDeletion, LinkedProjects } from '../../platform/calendarDeletion.ts';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { useBackgroundSync } from '../../platform/backgroundSync.ts';
import { calDavRetryDeadline, calDavRetryMessage, watchCalDavRetry } from '../../platform/caldavRetry.ts';
import { emptyCalendarCache, expireCalendarDeletions, prepareCalendarSync, refreshCalendarVersion, resolveCalendarEventConflict,
  saveAndroidCalendarText, saveCalendarEvent, scheduleCalendarDeletion, undoScheduledCalendarDeletion } from '../../application/calendarSync.ts';
import { projectCalendarDeletions, projectsForCalendarDeletion } from '../../platform/calendarDeletion.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { listSyncRequest, shouldRunQueuedPull } from '../webdav/listPullSync.ts';
import type { ListSyncPhase, ListSyncRequest } from '../webdav/listPullSync.ts';

type SyncState = { cache: CalendarCache; deletions: readonly CalendarDeletion[]; ready: boolean; busy: boolean; manualBusy: boolean; error: string; verifiedAt?: number;
  deletionError?: string };
const initial: SyncState = { cache: emptyCalendarCache, deletions: [], ready: false, busy: false, manualBusy: false, error: '' };
const message = (error: unknown) => error instanceof Error ? error.message : 'Calendar sync failed.';
const scopeFor = ({ endpoint, username }: CalendarAccount) => JSON.stringify([endpoint, username]);

function onlyHidesCalendars(previous: CalendarAccount | null, current: CalendarAccount) {
  if (!previous || scopeFor(previous) !== scopeFor(current) || previous.calendars.length !== current.calendars.length) return false;
  const visibleBefore = new Set(previous.calendars.filter(({ visible }) => visible).map(({ url }) => url));
  const visibleNow = current.calendars.filter(({ visible }) => visible);
  return visibleNow.length < visibleBefore.size && visibleNow.every(({ url }) => visibleBefore.has(url));
}

export function useCalendarSync(account: CalendarAccount | null | undefined, preparePull?: () => Promise<void>) {
  const [view, setView] = useState<{ scope: string; revision: string; state: SyncState }>();
  const previousAccount = useRef<CalendarAccount | null>(null);
  const session = useMemo(() => account && {
    account, scope: scopeFor(account),
    store: calendarCacheStore(account), active: false, phase: 'idle' as ListSyncPhase, again: false, read: 0,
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

  function sync(repeat = false, request: ListSyncRequest = 'automatic') {
    if (!session?.active) return;
    const account = session.account;
    const paused = () => !account.provider && !!account.id && calDavRetryDeadline(account.id) !== undefined;
    if (paused()) {
      if (session.phase === 'idle') {
        update({ error: calDavRetryMessage });
        void reload().catch((failure) => update({ error: message(failure) }));
      }
      return;
    }
    const work = prepareCalendarSync(account, session.store, () => session.active, paused,
      () => window.dispatchEvent(new Event('plaindo:calendar-link-operations')));
    const running = session.phase !== 'idle';
    session.phase = listSyncRequest(session.phase, request);
    if (running) {
      if (request === 'pull') update({ manualBusy: true });
      if (repeat) {
        session.again = true;
        // A save can send its queued change while an older read-only snapshot is still loading.
        void work.flush(reload, (error) => update({ error })).catch((failure) => update({ error: message(failure) }));
      }
      return;
    }
    update({ busy: true, manualBusy: session.phase === 'manual' });
    void (async () => {
      if (!session.active) return;
      let error = '';
      let verifiedAt: number | null = null;
      try {
        if (request === 'pull' && preparePull) await preparePull();
        if (!session.active) return;
        await reload();
        if (!session.active) return;
        const refreshed = (at: number) => { session.lastRefresh = at; verifiedAt = at; };
        const failures = await work.refresh(refreshed);
        error = failures.join(' ');
      } catch (failure) { error = message(failure); }
      try { await reload(error ? null : verifiedAt); }
      catch (failure) { error = message(failure); }
      update({ error });
    })().finally(() => {
      const pull = shouldRunQueuedPull(session.phase, paused());
      const again = session.again;
      session.phase = 'idle';
      session.again = false;
      if (pull) sync(false, 'pull');
      else {
        update({ busy: false, manualBusy: false });
        if (again) sync();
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
      if (session.phase !== 'idle') session.again = true;
      else sync();
    };
    const stopRetry = !session.account.provider && session.account.id
      ? watchCalDavRetry(session.account.id, resumeAfterRetry) : undefined;
    // A CalDAV account just added from a dialog starts syncing even during a visibility transition.
    if (!previous && session.account.provider !== 'android') sync();
    else if (onlyHidesCalendars(previous, session.account)) void reload().catch((failure) => update({ error: message(failure) }));
    else resume();
    const stopRefresh = watchCalendarRefresh(resume);
    const timer = window.setInterval(resume, 60_000);
    return () => {
      session.active = false;
      stopRetry?.();
      stopRefresh();
      window.clearInterval(timer);
    };
  }, [session]);

  useBackgroundSync(!!session, sync, () => !!session && session.phase !== 'idle');

  const heldUntil = Math.min(...state.deletions.filter(({ phase }) => phase === 'held').map(({ until }) => until));
  useEffect(() => {
    if (!session || !Number.isFinite(heldUntil)) return;
    let active = true;
    let timer: number | undefined;
    const expire = () => {
      void expireCalendarDeletions(session.account, session.store, () => session.active,
        (id) => session.undoFocused.has(id) && !document.hidden, undoNoticeTimeout,
        (error) => update({ deletionError: message(error) })).then(async (queued) => {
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
    await scheduleCalendarDeletion(session.account, session.store, event, scope, linked, () => session.active, undoNoticeTimeout);
    update({ deletionError: undefined });
    await reload().catch((error) => update({ deletionError: message(error) }));
  }

  async function undoDelete(id: string) {
    if (!session?.active) return;
    try {
      await undoScheduledCalendarDeletion(session.account, session.store, id);
      session.undoFocused.delete(id);
      await reload();
      sync(true);
    } catch (error) { update({ deletionError: message(error) }); }
  }

  function holdDeleteUndo(id: string, held: boolean) {
    if (held) session?.undoFocused.add(id);
    else session?.undoFocused.delete(id);
  }

  async function save(entry: Parameters<typeof saveCalendarEvent>[2]) {
    if (!session?.active) throw new Error('Open the calendar again before saving.');
    await saveCalendarEvent(session.account, session.store, entry);
    // The local write has committed. An interrupted read can be recovered by the next sync.
    await reload().catch((error) => update({ error: message(error) }));
    sync(true);
  }

  function saveEventText(event: CalendarOccurrence, changes: AndroidEventTextChanges) {
    if (!session?.active) return Promise.reject(new Error('Open the calendar again before saving.'));
    return saveAndroidCalendarText(session.account, session.store, event, changes, () => session.active,
      reload, (error) => update({ error: message(error) }), () => sync(true));
  }

  async function resolve(url: string, id: string, choice: 'server' | 'device') {
    if (!session?.active) throw new Error('Open the calendar again before resolving the conflict.');
    await resolveCalendarEventConflict(session.account, session.store, url, id, choice);
    await reload().catch((error) => update({ error: message(error) }));
    sync(true);
  }

  function refreshVersion(source: EventResource) {
    if (!session?.active) return Promise.reject(new Error('Reconnect the calendar before editing.'));
    return refreshCalendarVersion(session.account, session.store, source, () => session.active, reload);
  }

  return { ...state, sync: () => sync(true, 'manual'), refresh: () => sync(true), pullSync: () => sync(false, 'pull'), save, saveEventText, resolve, refreshVersion, reloadCache: reload,
    prepareDelete, deleteEvent, undoDelete, holdDeleteUndo };
}

export type CalendarSync = ReturnType<typeof useCalendarSync>;
