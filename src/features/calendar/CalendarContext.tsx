// SPDX-License-Identifier: MIT
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { watchCalendarRefresh } from './calendarRefresh.ts';
import { calendarAccountLabel, calendarCollectionKey, combineCalendarAccounts, updateCalendarSettings } from '../../calendar/calendars.ts';
import type { CalendarAccount, CalendarCollection } from '../../calendar/calendars.ts';
import { removeBrokenCalDavAccount, saveCalendarSelection, savedCalDavAccounts } from '../../platform/caldav.ts';
import { loadAndroidCalendar, saveAndroidCalendar } from '../../platform/androidCalendar.ts';
import { enableLocalCalendar, localCalendarInstallationId, savedLocalCalendar, saveLocalCalendar } from '../../platform/localCalendar.ts';
import { refreshBirthdays } from '../../platform/calendarDays.ts';
import { desktopAdapter, isDesktop } from '../../platform/windows.ts';
import { emptyCalendarCache } from '../../sync/caldav/offline.ts';
import { useCalendarSync } from './useCalendarSync.ts';
import type { CalendarSync } from './useCalendarSync.ts';
import { useCalendarMoves } from './useCalendarMoves.ts';

export type CalendarSource = {
  /** Stable while the account stays connected. */
  key: string;
  account: CalendarAccount | null | undefined;
  setAccount: (account: CalendarAccount | null) => void;
  sync: CalendarSync;
};

type CalDavAccounts = {
  accounts: CalendarAccount[] | undefined;
  /** Saved accounts that could not be opened; they can only be removed. */
  broken: string[];
  remove: (id: string) => Promise<void>;
  loadError: string;
  retry: () => void;
  add: (account: CalendarAccount) => void;
  reminders: { account?: CalendarAccount; cache: CalendarSync['cache']; ready: boolean };
};

type CalendarState = {
  account: CalendarSource['account'];
  sources: CalendarSource[];
  caldav: CalDavAccounts;
  setAndroid: (account: CalendarAccount | null) => void;
  addLocal: () => Promise<void>;
  /** Every saved connection has loaded without an error. */
  loaded: boolean;
  androidLoaded: boolean;
  sync: CalendarSync;
  moves: ReturnType<typeof useCalendarMoves>;
  sourceFor: (calendar: string) => CalendarSource | undefined;
  /** Saves new calendar preferences in the account that owns them. */
  saveCalendars: (source: CalendarSource, calendars: CalendarCollection[], defaultCalendar?: string) => Promise<void>;
};

const CalendarContext = createContext<CalendarState | null>(null);
const reconnect = () => Promise.reject(new Error('Reconnect the calendar account before saving.'));
const waiting: CalendarSync = {
  cache: emptyCalendarCache, deletions: [], ready: false, busy: false, manualBusy: false, error: '', sync: () => undefined,
  pullSync: () => undefined, refresh: () => undefined,
  save: reconnect, saveEventText: reconnect, resolve: reconnect, refreshVersion: reconnect, reloadCache: async () => {},
  prepareDelete: reconnect, deleteEvent: reconnect, undoDelete: reconnect, holdDeleteUndo: () => {},
};

/** Keeps the combined value while every part is the same object, so views do not recompute on unrelated renders. */
function useStable<Part, Value>(parts: Part[], combine: (parts: Part[]) => Value, extra?: unknown): Value {
  const saved = useRef<{ parts: Part[]; extra: unknown; value: Value }>(undefined);
  const previous = saved.current;
  if (!previous || previous.extra !== extra || previous.parts.length !== parts.length || previous.parts.some((part, index) => part !== parts[index])) {
    saved.current = { parts, extra, value: combine(parts) };
  }
  return saved.current!.value;
}

function useCombinedCache(sources: CalendarSource[]) {
  const caches = sources.map((source) => source.sync.cache);
  const calendars = useStable(caches.map((entry) => entry.calendars), (parts) => parts.flat());
  const resources = useStable(caches.map((entry) => entry.resources), (parts) => parts.flat());
  const changes = useStable(caches.map((entry) => entry.changes), (parts) => parts.flat());
  const lastRefresh = Math.max(0, ...caches.map((entry) => entry.lastRefresh ?? 0)) || undefined;
  return useMemo(() => ({ calendars, resources, changes, lastRefresh }), [calendars, resources, changes, lastRefresh]);
}

/** Runs the sync of one CalDAV account. A component per account lets the number of accounts change. */
function AccountSync({ id, account, report, preparePull }: {
  id: string; account: CalendarAccount; report: (id: string, sync: CalendarSync | undefined) => void;
  preparePull?: () => Promise<void>;
}) {
  const sync = useCalendarSync(account, preparePull);
  // The sync functions belong to the account version, so report them again when it changes.
  useEffect(() => {
    report(id, sync);
    return () => report(id, undefined);
  }, [id, account, sync.cache, sync.ready, sync.busy, sync.manualBusy, sync.error, sync.verifiedAt, sync.deletions, sync.deletionError]);
  return null;
}

export function CalendarProvider({ children }: { children: ReactNode }) {
  const [accounts, setAccounts] = useState<CalendarAccount[]>();
  const [android, setAndroid] = useState<CalendarAccount | null | undefined>();
  const [androidLoaded, setAndroidLoaded] = useState(false);
  const [broken, setBroken] = useState<string[]>([]);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loadedAttempt, setLoadedAttempt] = useState<number>();
  const [syncs, setSyncs] = useState<Record<string, CalendarSync>>({});
  const androidRevision = useRef(0);
  const refreshAndroid = useRef<() => Promise<void>>(async () => {});
  const replaceAndroid = useCallback((next: CalendarAccount | null) => {
    androidRevision.current++;
    setAndroid(next);
    setAndroidLoaded(true);
  }, []);

  useEffect(() => {
    let active = true;
    let generation = 0;
    let pending: { revision: number; work: Promise<void> } | undefined;
    const reload = () => {
      if (document.hidden) return Promise.resolve();
      void refreshBirthdays().catch(() => undefined);
      const localRevision = androidRevision.current;
      if (pending?.revision === localRevision) return pending.work;
      const request = ++generation;
      const work = loadAndroidCalendar().then((next) => {
        if (!active || request !== generation || localRevision !== androidRevision.current) return;
        setAndroidLoaded(true);
        setAndroid((current) =>
          current?.id === next?.id && current?.connectionId === next?.connectionId &&
          JSON.stringify(current?.calendars) === JSON.stringify(next?.calendars) &&
          current?.defaultCalendar === next?.defaultCalendar ? current ?? null : next);
      }).catch(() => { if (active && request === generation) setAndroid((current) => current ?? null); })
        .finally(() => { if (request === generation) pending = undefined; });
      pending = { revision: localRevision, work };
      return work;
    };
    refreshAndroid.current = reload;
    void reload();
    const stopRefresh = watchCalendarRefresh(reload, false);
    const timer = window.setInterval(reload, 60_000);
    return () => {
      active = false;
      stopRefresh();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoadError('');
    void Promise.all([savedCalDavAccounts(), isDesktop ? savedLocalCalendar() : null]).then(([saved, local]) => {
      // Stores the link identity in the Local calendar journal now, so the next backup carries it.
      if (local) void localCalendarInstallationId().catch(() => undefined);
      if (!active) return;
      setAccounts(local ? [...saved.accounts, local] : saved.accounts);
      setBroken(saved.broken);
      setLoadedAttempt(attempt);
    })
      .catch((failure) => {
        if (active) {
          setAccounts([]);
          setLoadError(failure instanceof Error ? failure.message : 'The calendar could not be opened.');
        }
      });
    return () => { active = false; };
  }, [attempt]);

  const report = useCallback((id: string, sync: CalendarSync | undefined) => setSyncs((current) => {
    if (sync) return { ...current, [id]: sync };
    const { [id]: _removed, ...rest } = current;
    return rest;
  }), []);

  const replace = useCallback((id: string, next: CalendarAccount | null) => setAccounts((current = []) => next
    ? current.some((entry) => entry.id === id) ? current.map((entry) => entry.id === id ? next : entry) : [...current, next]
    : current.filter((entry) => entry.id !== id)), []);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  useEffect(() => {
    if (!desktopAdapter?.backup) return;
    window.addEventListener('plaindo:local-calendar-restored', retry);
    return () => window.removeEventListener('plaindo:local-calendar-restored', retry);
  }, [retry]);

  const sources = useMemo(() => [...(accounts ?? []).flatMap((account): CalendarSource[] => account.id ? [{
    key: `caldav:${account.id}`, account, setAccount: (next) => replace(account.id!, next),
    sync: syncs[account.id] ?? waiting,
  }] : []), ...(android?.id ? [{
    key: android.id, account: android, setAccount: replaceAndroid, sync: syncs[android.id] ?? waiting,
  }] : [])], [accounts, android, syncs, replace, replaceAndroid]);
  const connected = sources.filter((source) => !!source.account);
  const moves = useCalendarMoves(sources);
  const loading = accounts === undefined || android === undefined;
  const account = useStable(connected.map((source) => source.account!),
    (parts) => combineCalendarAccounts(parts) ?? (loading ? undefined : null), loading);
  const sourceFor = (calendar: string) => connected.find((source) =>
    source.account?.calendars.some(({ url }) => calendarCollectionKey(url) === calendarCollectionKey(calendar)));
  const cache = useCombinedCache(connected);
  const caldavSources = connected.filter((source) => source.account?.provider !== 'android');
  const reminderAccount = useStable(caldavSources.map((source) => source.account!), combineCalendarAccounts);
  const reminderCache = useCombinedCache(caldavSources);
  const several = connected.length > 1;
  const sync: CalendarSync = {
    cache, deletions: connected.flatMap((source) => source.sync.deletions),
    deletionError: connected.find(({ sync }) => sync.deletionError)?.sync.deletionError,
    ready: connected.every((source) => source.sync.ready), busy: connected.some((source) => source.sync.busy),
    manualBusy: connected.some((source) => source.sync.manualBusy),
    error: connected.flatMap((source) => !source.sync.error ? []
      : several ? `${calendarAccountLabel(source.account!)}: ${source.sync.error}` : source.sync.error).join(' '),
    sync: () => {
      moves.sync();
      for (const source of connected) {
        if (source.account?.provider === 'android') void refreshAndroid.current().then(source.sync.sync);
        else source.sync.sync();
      }
    },
    refresh: () => {
      for (const source of connected) source.sync.refresh();
    },
    pullSync: () => {
      moves.sync();
      for (const source of connected) source.sync.pullSync();
    },
    reloadCache: async () => { await Promise.all(connected.map((source) => source.sync.reloadCache())); },
    async refreshVersion(event) {
      const source = sourceFor(event.calendar);
      if (!source) throw new Error('Reconnect the calendar before editing.');
      return source.sync.refreshVersion(event);
    },
    async save(entry) {
      const source = sourceFor('source' in entry ? entry.source.calendar : entry.calendar);
      if (!source) throw new Error('Reconnect the calendar account before saving.');
      return source.sync.save(entry);
    },
    async saveEventText(event, changes) {
      const source = sourceFor(event.source.calendar);
      if (!source) throw new Error('Reconnect the calendar account before saving.');
      return source.sync.saveEventText(event, changes);
    },
    prepareDelete(event, scope) {
      return sourceFor(event.source.calendar)?.sync.prepareDelete(event, scope) ?? reconnect();
    },
    deleteEvent(event, scope, expected) {
      return sourceFor(event.source.calendar)?.sync.deleteEvent(event, scope, expected) ?? reconnect();
    },
    async undoDelete(id) {
      await connected.find(({ sync }) => sync.deletions.some((item) => item.id === id))?.sync.undoDelete(id);
    },
    holdDeleteUndo(id, held) {
      connected.find(({ sync }) => sync.deletions.some((item) => item.id === id))?.sync.holdDeleteUndo(id, held);
    },
    async resolve(url, id, choice) {
      const source = connected.find((entry) => entry.sync.cache.changes.some((change) => change.url === url));
      if (!source) throw new Error('This conflict changed. Review it again.');
      return source.sync.resolve(url, id, choice);
    },
  };

  async function saveCalendars(source: CalendarSource, calendars: CalendarCollection[], defaultCalendar?: string) {
    const current = source.account;
    if (!current) throw new Error('Reconnect the calendar account before saving.');
    const settings = defaultCalendar === undefined
      ? updateCalendarSettings(calendars, current.defaultCalendar, current.defaultSelectedAt)
      : updateCalendarSettings(calendars, defaultCalendar, Date.now());
    source.setAccount(current.provider === 'android' ? saveAndroidCalendar(current, settings)
      : current.provider === 'local' ? await saveLocalCalendar(settings) : await saveCalendarSelection(current, settings));
  }

  const state: CalendarState = {
    account, sources, sync, moves, sourceFor, saveCalendars, setAndroid: replaceAndroid,
    async addLocal() {
      const local = await enableLocalCalendar();
      replace(local.id!, local);
    },
    loaded: loadedAttempt === attempt && !loading && !loadError, androidLoaded,
    caldav: { accounts: accounts?.filter((entry) => entry.provider !== 'local'), broken, loadError, retry,
      reminders: { account: reminderAccount, cache: reminderCache,
        ready: accounts !== undefined && !loadError && caldavSources.every((source) => source.sync.ready) },
      async remove(id) {
        await removeBrokenCalDavAccount(id);
        setBroken((current) => current.filter((entry) => entry !== id));
      },
      add: (next) => { if (next.id) replace(next.id, next); } },
  };
  return <CalendarContext.Provider value={state}>
    {(accounts ?? []).map((entry) => entry.id && <AccountSync key={entry.id} id={entry.id} account={entry} report={report} />)}
    {android?.id && <AccountSync key={android.id} id={android.id} account={android} report={report}
      preparePull={() => refreshAndroid.current()} />}
    {children}
  </CalendarContext.Provider>;
}

export function useCalendar() {
  return useContext(CalendarContext);
}
