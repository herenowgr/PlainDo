// SPDX-License-Identifier: MIT
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CalendarDays, ChevronRight, Plus } from 'lucide-react';
import { BackButton } from '../../design/BackButton.tsx';
import { formatDateTime } from '../../design/timeFormat.ts';
import { calendarAccountLabel, calendarColorOverride, calendarDisplayColor, calendarGroups, canWriteCalendar, mergeDiscoveredCalendars, updateCalendarSettings } from '../../calendar/calendars.ts';
import type { CalendarAccess, CalendarAccount, CalendarCollection, CalendarSettings } from '../../calendar/calendars.ts';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { connectCalendars, disconnectCalendars, refreshCalendars } from '../../platform/caldav.ts';
import { CalDavError } from '../../sync/caldav/discovery.ts';
import { connectionProblemKind } from '../../sync/connectionStatus.ts';
import { createAndroidCalendar, discoverAndroidCalendars, disconnectAndroidCalendar, openAndroidCalendarSettings,
  requestAndroidCalendarPermissions, saveAndroidCalendar, supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { CalendarDaySettings } from './CalendarDaySettings.tsx';
import { CalendarShortcut } from './CalendarShortcut.tsx';
import { CalendarColorSwatch } from './CalendarColorSwatch.tsx';
import { CalendarMoveStatus, CalendarSyncStatus } from './CalendarSyncPanel.tsx';
import { CalendarStripSettings, DesktopCalendarVisibility } from './CalendarVisibility.tsx';
import type { CalendarRange } from './CalendarEvents.tsx';
import { readCalendarView } from '../../calendar/lastView.ts';
import type { CalendarMode } from '../../calendar/lastView.ts';
import { useCalendar } from './CalendarContext.tsx';
import type { CalendarSource } from './CalendarContext.tsx';
import { Select } from '../../design/Select.tsx';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import { isDesktop } from '../../platform/windows.ts';
import { useModalDialog } from '../useModalDialog.ts';
import './calendar.css';

const CalendarEvents = lazy(() => import('./CalendarEvents.tsx').then((module) => ({ default: module.CalendarEvents })));
const TodayCalendarCount = lazy(() => import('./CalendarEvents.tsx').then((module) => ({ default: module.TodayCalendarCount })));

const accessLabels: Record<CalendarAccess, string> = {
  writable: 'Writable', 'read-only': 'Read-only', limited: 'Limited access', unknown: 'Access unconfirmed',
};
type CalendarPreference = Partial<Pick<CalendarCollection, 'visible' | 'mode' | 'colorOverride'>>;

function message(error: unknown) {
  return error instanceof Error ? error.message : 'The calendar could not be updated.';
}

export function CalendarHome({ settings = false, shortcutClose, reviewRange, connectOnOpen, onSearch }: {
  connectOnOpen?: boolean;
  settings?: boolean; shortcutClose?: () => void; reviewRange?: CalendarRange;
  onSearch?: (range: CalendarRange) => void;
}) {
  const calendar = useCalendar();
  // The dialog shows one account; `adding` connects a new CalDAV account.
  const [dialog, setDialog] = useState<{ screen: 'connect' | 'manage'; source?: string; adding?: boolean }>();
  const [showEvents, setShowEvents] = useState(false);
  const [eventMode, setEventMode] = useState<CalendarMode>(() => readCalendarView() ?? 'day');
  const [defaultBusy, setDefaultBusy] = useState(false);
  const [defaultProblem, setDefaultProblem] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const eventTrigger = useRef<HTMLButtonElement>(null);
  const openingShortcut = useRef(!!shortcutClose);
  const account = calendar?.account;
  useEffect(() => {
    if (!openingShortcut.current || account === undefined) return;
    openingShortcut.current = false;
    if (account) setShowEvents(true);
    else if (!isDesktop || connectOnOpen) setDialog({ screen: 'connect', adding: true });
  }, [account, connectOnOpen]);

  if (!calendar) return null;
  const { sources, caldav, sync: calendarSync } = calendar;
  const hasVisible = account?.calendars.some((calendar) => calendar.visible);
  const dialogSource = dialog?.source === undefined ? undefined : sources.find(({ key }) => key === dialog.source);
  const closeDialog = !isDesktop && shortcutClose ? shortcutClose : () => setDialog(undefined);

  function open(button: HTMLButtonElement, next: NonNullable<typeof dialog>) {
    trigger.current = button;
    setDialog(next);
  }

  function openEvents(button: HTMLButtonElement, mode: CalendarMode = 'month') {
    eventTrigger.current = button;
    setEventMode(mode);
    setShowEvents(true);
  }

  const calendarDialog = dialog?.adding ? <CalendarConnection trigger={trigger.current} onClose={closeDialog}
    onCalDavConnected={settings ? (saved) => setDialog({ screen: 'manage', source: `caldav:${saved.id}` }) : undefined}
    onDone={settings ? closeDialog : () => { setDialog(undefined); setShowEvents(true); }} />
    : dialog && dialogSource?.account?.provider === 'android' ? <CalendarConnection trigger={trigger.current}
      initial="android" onClose={closeDialog} onDone={closeDialog} />
    : dialog && dialogSource && <CalendarDialog
    key={dialog.source ?? 'new'} source={dialog.adding ? undefined : dialogSource}
    screen={dialog.screen}
    others={caldav.accounts?.filter((entry) => entry !== dialogSource?.account) ?? []}
    onScreen={(screen) => setDialog({ ...dialog, screen })}
    onConnected={(saved) => {
      if (dialogSource) dialogSource.setAccount(saved);
      else caldav.add(saved);
      setDialog({ screen: 'manage', source: `caldav:${saved.id}` });
    }}
    onClose={closeDialog} trigger={trigger.current} />;
  const events = showEvents && account && <Suspense fallback={<p role="status">Opening calendar…</p>}>
    <CalendarEvents account={account} sync={calendarSync} initialMode={reviewRange?.mode ?? eventMode} initialDate={reviewRange?.date}
      inline={isDesktop && !!shortcutClose} onClose={shortcutClose ?? (() => setShowEvents(false))} trigger={eventTrigger.current}
      onSearch={onSearch} />
  </Suspense>;

  if (settings) {
    const conflicts = calendarSync.cache.changes.some(({ conflict }) => conflict);
    const writable = sources.flatMap((source) => source.account ? [{ source,
      calendars: source.account.calendars.filter((entry) => entry.visible && canWriteCalendar(entry)) }] : [])
      .filter(({ calendars }) => calendars.length);
    const several = sources.filter((source) => source.account).length > 1;
    const savedDefault = account?.defaultCalendar ?? '';
    const chooseDefault = (url: string) => {
      const owner = calendar.sourceFor(url);
      if (!owner?.account || defaultBusy) return;
      setDefaultBusy(true);
      setDefaultProblem('');
      void calendar.saveCalendars(owner, owner.account.calendars, url)
        .catch((failure) => setDefaultProblem(message(failure))).finally(() => setDefaultBusy(false));
    };
    const choices = new Map(writable.flatMap(({ calendars }) => calendars.map((entry) => [entry.url, entry] as const)));
    const defaultPicker = <Select label="Default calendar" value={savedDefault} busy={defaultBusy}
        rowValue={choices.get(savedDefault)?.name ?? 'None'}
        renderOption={(url, name) => {
          const entry = choices.get(url);
          return entry && <CalendarName name={name} color={calendarDisplayColor(entry) ?? 'var(--action)'} />;
        }}
        disabled={defaultBusy || !writable.length} onChange={chooseDefault}>
        {!writable.length && <option value="">No writable calendar selected</option>}
        {several ? writable.map(({ source, calendars }) => <optgroup key={source.key} label={calendarAccountLabel(source.account!)}>
          {calendars.map(({ url, name, sourceLabel }) => <option value={url} key={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
        </optgroup>) : [...choices.values()].map(({ url, name, sourceLabel }) =>
          <option value={url} key={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
      </Select>;
    const connected = sources.filter((source) => source.account);
    const add = (button: HTMLButtonElement) => open(button, { screen: 'connect', adding: true });
    return <>
      <SettingsGroup title="Calendar" id="calendar-settings-heading" focusable={isDesktop} className="calendar-settings"
        action={connected.length > 0 && <button type="button" className="text-button section-action" disabled={calendarSync.busy}
          onClick={calendarSync.sync}>{calendarSync.busy ? 'Syncing…' : 'Sync now'}</button>}>
        {caldav.loadError ? <><p className="error" role="alert">{caldav.loadError}</p>
          <button type="button" className="text-button" onClick={caldav.retry}>Retry calendar settings</button></>
          : caldav.accounts === undefined ? <p role="status">Opening calendar settings…</p>
            : !connected.length && !caldav.broken.length ? <div className="settings-line"><p>Not connected</p>
              <button type="button" className="text-button" onClick={(event) => add(event.currentTarget)}>Connect calendar</button>
            </div> : <ul className="records calendar-accounts" aria-label="Calendar accounts">
              {connected.map((source) => <li key={source.key}>
                <AccountRow source={source} onOpen={(button) => open(button, { screen: 'manage', source: source.key })} />
              </li>)}
              {caldav.broken.map((id) => <li key={id}><BrokenAccountRow remove={() => caldav.remove(id)} /></li>)}
              <li><button type="button" className="list-link calendar-add-account" onClick={(event) => add(event.currentTarget)}>
                <span><Plus aria-hidden size={16} /> Add calendar</span>
              </button></li>
            </ul>}
        {account && <>
          {defaultProblem && <p className="error" role="alert">{defaultProblem}</p>}
          {isDesktop ? <>
            {defaultPicker}
            <h3>Display</h3>
            <CalendarDaySettings />
            <DesktopCalendarVisibility inline />
          </> : defaultPicker}
          {conflicts && <button type="button" className="text-button" onClick={(event) => openEvents(event.currentTarget)}>Review calendar conflicts</button>}
        <CalendarMoveStatus />
        </>}
      </SettingsGroup>
      {account && !isDesktop && <div className="settings-section calendar-settings">
        <CalendarStripSettings />
        <CalendarDaySettings />
        {supportsAndroidCalendar() && <CalendarShortcut />}
      </div>}
      {events || calendarDialog}
    </>;
  }

  if (isDesktop && shortcutClose) return <>
    {events || <section className="desktop-calendar-view desktop-calendar-connect">
      <BackButton data-android-back onClick={shortcutClose} />
      <h1 id="desktop-calendar-heading" tabIndex={-1}>Calendars</h1>
      <p>See your events next to your lists. Use a Local calendar on this PC, or connect a CalDAV account.</p>
      <button type="button" className="primary" onClick={(event) => open(event.currentTarget, { screen: 'connect', adding: true })}>Connect calendar</button>
    </section>}
    {calendarDialog}
  </>;

  // One Home row, like the other lists (DS-CAL-04): today's count opens today in the last chosen view, or Connect when none is set up.
  return <section className="calendar-home" aria-label="Calendar">
    <ul className="records">
      <li>
        <button type="button" className="list-link" onClick={(event) => {
          if (account) openEvents(event.currentTarget, readCalendarView() ?? 'day');
          else if (account === null) open(event.currentTarget, { screen: 'connect', adding: true });
        }}>
          <span className="list-name"><CalendarDays className="tile-icon" aria-hidden size={20} />Calendar</span>
          <span className="calendar-home-state">
            {account === null && 'Connect'}
            {account && hasVisible && <Suspense fallback={null}>
              <TodayCalendarCount account={account} cache={calendarSync.cache} />
            </Suspense>}
          </span>
        </button>
      </li>
    </ul>
    {events || calendarDialog}
  </section>;
}

export function CalendarConnection({ onClose, onDone, onCalDavConnected, trigger, initial = 'sources', needsWritable = false }: {
  onClose: () => void; onDone: () => void; trigger: HTMLElement | null;
  onCalDavConnected?: (account: CalendarAccount) => void;
  initial?: 'sources' | 'android' | 'caldav'; needsWritable?: boolean;
}) {
  const calendar = useCalendar();
  const [screen, setScreen] = useState(initial);
  const [discovered, setDiscovered] = useState<CalendarAccount>();
  const [blocked, setBlocked] = useState<'read' | 'write'>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nativeAccount = calendar?.sources.find((source) => source.account?.provider === 'android')?.account;

  async function discover(requestPermission: boolean, create = false) {
    setScreen('android');
    setProblem('');
    setBusy(true);
    try {
      if (requestPermission) {
        const permission = await requestAndroidCalendarPermissions();
        setBlocked(!permission.read ? 'read' : !permission.write ? 'write' : undefined);
        if (!permission.read) { setDiscovered(undefined); return; }
      }
      const created = create ? await createAndroidCalendar() : undefined;
      const next = await discoverAndroidCalendars();
      const settings = discovered ? mergeDiscoveredCalendars(next.calendars, discovered) : next;
      setDiscovered({ ...next, ...settings, calendars: settings.calendars.map((entry) => ({
        ...entry, visible: (created && new URL(entry.url).pathname.split('/')[1] === String(created.id)) ||
          entry.visible,
      })) });
    } catch (failure) { setProblem(message(failure)); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (initial === 'android') void discover(true);
  }, []);

  useEffect(() => {
    if (screen === 'caldav') return;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); if (trigger?.isConnected) trigger.focus(); };
  }, [screen === 'caldav', trigger]);

  useEffect(() => { heading.current?.focus(); }, [screen]);
  if (!calendar) return null;
  if (screen === 'caldav') {
    return <CalendarDialog screen="connect" needsWritable={needsWritable}
      trigger={trigger} others={calendar.caldav.accounts ?? []} onScreen={() => undefined}
      onConnected={(saved) => {
        calendar.caldav.add(saved);
        if (onCalDavConnected) onCalDavConnected(saved);
        else onDone();
      }} onClose={initial === 'caldav' ? onClose : () => setScreen('sources')} />;
  }

  const canContinue = discovered && (!needsWritable || discovered.calendars.some((entry) => entry.visible && canWriteCalendar(entry)));
  const changeCalendar = (url: string, preference: CalendarPreference) => setDiscovered((current) => current && ({
    ...current, calendars: current.calendars.map((entry) => entry.url === url ? { ...entry, ...preference } : entry),
  }));
  const goBack = () => {
    if (busy) return;
    if (screen === 'sources' || initial === 'android') onClose();
    else { setProblem(''); setScreen('sources'); }
  };
  return <dialog className={`calendar-dialog calendar-dialog-manage${screen === 'android' ? ' calendar-visibility' : ''}`}
    ref={dialog} aria-labelledby="calendar-source-title" onCancel={(event) => {
      event.preventDefault();
      event.stopPropagation();
      goBack();
    }}>
    <h2 id="calendar-source-title" ref={heading} tabIndex={-1}>{screen === 'android' ? 'Android calendars'
      : needsWritable ? 'Choose a writable calendar' : 'Connect calendar'}</h2>
    <div className="editor calendar-management-content">
      {screen === 'sources' ? <>
        {needsWritable && <p>Show a calendar you can edit, or connect one to continue.</p>}
        <ul className="records">
          {needsWritable && calendar.sources.flatMap((source) => source.account?.calendars
            .filter((entry) => !entry.visible && canWriteCalendar(entry))
            .map((entry) => <li key={entry.url}><button type="button" className="list-link" disabled={busy} onClick={() => {
              setBusy(true);
              setProblem('');
              void calendar.saveCalendars(source, source.account!.calendars.map((item) =>
                item.url === entry.url ? { ...item, visible: true } : item), entry.url)
                .then(onDone).catch((failure) => setProblem(message(failure))).finally(() => setBusy(false));
            }}><span>{entry.name}<small className="calendar-source-label">{entry.sourceLabel ?? 'CalDAV'}</small></span><ChevronRight aria-hidden size={16} /></button></li>) ?? [])}
          {isDesktop && !calendar.sources.some((source) => source.account?.provider === 'local') && <li>
            <button type="button" className="list-link" disabled={busy} onClick={() => {
              setBusy(true);
              setProblem('');
              void calendar.addLocal().then(onDone).catch((failure) => setProblem(message(failure))).finally(() => setBusy(false));
            }}><span>Local calendar<small className="calendar-source-label">Events stay on this device.</small></span><ChevronRight aria-hidden size={16} /></button>
          </li>}
          {supportsAndroidCalendar() && <li><button type="button" className="list-link" onClick={() => void discover(true)}>
            Android calendars <ChevronRight aria-hidden size={16} /></button></li>}
          <li><button type="button" className="list-link" onClick={() => { setProblem(''); setScreen('caldav'); }}>
            CalDAV <ChevronRight aria-hidden size={16} /></button></li>
        </ul>
      </> : <>
        {busy && <p role="status">Opening Android calendars…</p>}
        {blocked && <><p>{blocked === 'read' ? 'Allow calendar access in Android Settings to see events.'
          : 'You can view events. Allow write access in Android Settings to make changes.'}</p>
          <div className="record-controls">
            <button type="button" className="text-button" disabled={busy} onClick={() => void discover(true)}>Try again</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => {
              void openAndroidCalendarSettings().catch((failure) => setProblem(message(failure)));
            }}>Open Android Settings</button>
          </div></>}
        {discovered?.calendars.length ? calendarGroups(discovered).map(({ label, entries }) => <fieldset key={label} className="calendar-selection">
          <legend>{label}</legend>
          {entries.map((entry) => initial === 'android' && !needsWritable
            ? <ManagedCalendarRow key={entry.url} calendar={entry} busy={busy} onChange={(preference) => changeCalendar(entry.url, preference)} />
            : <label key={entry.url} className="calendar-choice">
            <input type="checkbox" checked={entry.visible} disabled={busy}
              onChange={(event) => changeCalendar(entry.url, { visible: event.currentTarget.checked })} />
            <CalendarName name={entry.name} color={calendarDisplayColor(entry)} />
            {!canWriteCalendar(entry) && <small>Read-only</small>}
          </label>)}
        </fieldset>) : discovered && <p>No Android calendars found.</p>}
        {discovered && !blocked && !busy && !canContinue && <p role="status" className="calendar-warning">Select a calendar you can edit, or create one to continue.</p>}
        {discovered && !blocked && <button type="button" className="text-button" disabled={busy}
          onClick={() => void discover(false, true)}>Create device-only calendar</button>}
        {nativeAccount && !needsWritable && <button type="button" className="text-button" disabled={busy} onClick={() => {
          disconnectAndroidCalendar(); calendar.setAndroid(null); onClose();
        }}>Disconnect Android calendars</button>}
      </>}
      {problem && <p className="error" role="alert">{problem}</p>}
    </div>
    <footer className="calendar-management-footer">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={goBack}>{screen === 'sources' ? 'Cancel' : 'Back'}</button>
      {screen === 'android' && <button type="button" className="primary" disabled={!canContinue || busy} onClick={() => {
        if (!discovered) return;
        try {
          calendar.setAndroid(saveAndroidCalendar(discovered,
            updateCalendarSettings(discovered.calendars, discovered.defaultCalendar, discovered.defaultSelectedAt)));
          onDone();
        } catch (failure) { setProblem(message(failure)); }
      }}>Done</button>}
    </footer>
  </dialog>;
}

function AccountRow({ source, onOpen }: { source: CalendarSource; onOpen: (button: HTMLButtonElement) => void }) {
  const account = source.account!;
  const { sync } = source;
  const total = account.calendars.length;
  const shown = account.calendars.filter(({ visible }) => visible).length;
  const pending = sync.cache.changes.filter(({ conflict }) => !conflict).length;
  const failure = connectionProblemKind(sync.error);
  const problem = sync.busy ? undefined : sync.cache.changes.some(({ conflict }) => conflict) ? 'Conflict'
    : sync.error ? failure === 'offline' ? 'Offline' : failure === 'credentials' ? 'Sign-in required' : 'Sync unavailable' : undefined;
  const state = sync.busy ? 'Syncing…' : problem ?? (pending ? `${pending} pending`
    : shown < total ? `${shown} of ${total} shown` : `${total} ${total === 1 ? 'calendar' : 'calendars'}`);
  return <button type="button" className="list-link calendar-account" onClick={(event) => onOpen(event.currentTarget)}>
    <span className="calendar-account-name">{calendarAccountLabel(account)}</span>
    <span className={problem ? 'calendar-account-problem' : undefined}>{account.provider === 'local' ? 'Events stay on this device.' : state} <ChevronRight aria-hidden size={16} /></span>
  </button>;
}

/** A saved account that cannot be opened (its key is gone): it can only be removed and added again. */
function BrokenAccountRow({ remove }: { remove: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return <div className="calendar-account calendar-account-broken">
    <span className="calendar-account-problem">{problem || 'A saved account can’t be opened. Remove it and add it again.'}</span>
    <button type="button" className="text-button" disabled={busy} onClick={() => {
      setBusy(true);
      setProblem('');
      void remove().catch((failure) => { setProblem(message(failure)); setBusy(false); });
    }}>{busy ? 'Removing…' : 'Remove'}</button>
  </div>;
}

function CalendarDialog({ source, screen, others, onScreen, onConnected, onClose, trigger, needsWritable = false }: {
  /** The account to manage or reconnect; none when adding a CalDAV account. */
  source?: CalendarSource;
  screen: 'connect' | 'manage';
  /** The other CalDAV accounts: their calendars and colors are already taken. */
  others: readonly CalendarAccount[];
  onScreen: (screen: 'connect' | 'manage') => void;
  onConnected: (account: CalendarAccount) => void;
  onClose: () => void;
  trigger: HTMLElement | null;
  needsWritable?: boolean;
}) {
  const calendarContext = useCalendar();
  const account = source?.account ?? null;
  const sync = source?.sync;
  const onUpdate = (next: CalendarAccount | null) => source?.setAccount(next);
  const heading = useRef<HTMLHeadingElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const requesting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [problem, setProblem] = useState('');
  const [authError, setAuthError] = useState(false);
  const [discovered, setDiscovered] = useState<CalendarSettings>();
  const select = useRef<(value: CalendarSettings | null) => void>(undefined);
  const entered = useRef<{ url: string; username: string }>(undefined);

  const dialog = useModalDialog(trigger, null, 'trigger');

  const choosingCalendars = !!discovered;
  useEffect(() => { heading.current?.focus(); }, [screen, choosingCalendars]);
  useEffect(() => {
    if (!authError) return;
    const field = password.current;
    const error = document.getElementById('calendar-connection-problem');
    const reveal = () => {
      if (document.activeElement === field) error?.scrollIntoView({ block: 'nearest' });
    };
    field?.focus();
    reveal();
    window.visualViewport?.addEventListener('resize', reveal);
    return () => window.visualViewport?.removeEventListener('resize', reveal);
  }, [authError]);
  useEffect(() => () => { select.current?.(null); }, []);

  function clearProblem() {
    setProblem('');
    setAuthError(false);
  }

  async function perform(task: () => Promise<void>) {
    if (requesting.current) return;
    requesting.current = true;
    setBusy(true);
    clearProblem();
    try { await task(); }
    catch (failure) {
      setProblem(message(failure));
      setAuthError(screen === 'connect' && failure instanceof CalDavError && failure.status === 401);
    } finally { requesting.current = false; setBusy(false); }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? '');
    entered.current = { url: value('url'), username: value('username') };
    void perform(async () => {
      const saved = await connectCalendars({ url: value('url'), username: value('username'), password: value('password') },
        account ?? undefined, others, sync?.cache.changes.length ?? 0, account ? undefined : (settings) =>
          new Promise((resolve) => { select.current = resolve; setDiscovered(settings); }));
      if (saved) onConnected(saved);
    });
  }

  function changeCalendar(url: string, preference: CalendarPreference) {
    if (!account || !source || !calendarContext) return;
    const calendars = account.calendars.map((calendar) => calendar.url === url ? { ...calendar, ...preference } : calendar);
    void perform(() => calendarContext.saveCalendars(source, calendars));
  }

  function resolveSelection(settings: CalendarSettings | null) {
    select.current?.(settings);
    select.current = undefined;
    setDiscovered(undefined);
  }

  const needsSelection = needsWritable && !!discovered && !discovered.calendars.some((entry) => entry.visible && canWriteCalendar(entry));
  const managesAndroidAccount = screen === 'manage' && !discovered && supportsAndroidCalendar();
  const alert = problem && !confirmDisconnect && <p className="error" id="calendar-connection-problem" role="alert">{problem}</p>;
  return <dialog className={`calendar-dialog${screen === 'manage' || discovered ? ' calendar-dialog-manage' : ' calendar-dialog-connect'}${managesAndroidAccount ? ' calendar-dialog-manage-android' : ''}`} ref={dialog} aria-labelledby="calendar-dialog-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.target !== event.currentTarget) return;
    if (discovered) resolveSelection(null);
    else if (!requesting.current) onClose();
  }}>
    <h2 id="calendar-dialog-title" tabIndex={-1} ref={heading}>{discovered ? 'Show calendars' : screen === 'connect' ? 'Connect to CalDAV' : 'Manage calendars'}</h2>
    {account && <p className="calendar-account-label">{calendarAccountLabel(account)}</p>}
    {!authError && alert}
    {discovered ? <>
      <div className="editor calendar-management-content">
        {discovered.calendars.length ? <fieldset className="calendar-selection">
          <legend>CalDAV</legend>
          {discovered.calendars.map((entry) => <label key={entry.url} className="calendar-choice">
            <input type="checkbox" checked={entry.visible} onChange={(event) => {
              const visible = event.currentTarget.checked;
              setDiscovered({ ...discovered, calendars: discovered.calendars.map((item) => item.url === entry.url ? { ...item, visible } : item) });
            }} />
            <CalendarName name={entry.name} color={calendarDisplayColor(entry)} />
            {!canWriteCalendar(entry) && <small>{accessLabels[entry.access]}</small>}
          </label>)}
        </fieldset> : <p>No event calendars found.</p>}
        {needsSelection && <p role="status" className="calendar-warning">Select a calendar you can edit, or go back to connect another account.</p>}
      </div>
      <footer className="calendar-management-footer">
        <button type="button" className="text-button" data-android-back onClick={() => resolveSelection(null)}>Back</button>
        <button type="button" className="primary" disabled={needsSelection}
          onClick={() => resolveSelection(updateCalendarSettings(discovered.calendars, discovered.defaultCalendar))}>Done</button>
      </footer>
    </> : screen === 'connect' ? <form className="editor" onSubmit={connect} onChange={() => { if (authError) clearProblem(); }}>
      <label>CalDAV URL<input type="url" name="url" defaultValue={entered.current?.url ?? account?.endpoint} placeholder="https://calendar.example.com" required /></label>
      <label>Username<input name="username" defaultValue={entered.current?.username ?? account?.username} autoComplete="username" autoCapitalize="none"
        aria-invalid={authError || undefined} aria-describedby={authError ? 'calendar-connection-problem' : undefined} /></label>
      <label>Password<input ref={password} type="password" name="password" autoComplete="current-password"
        aria-invalid={authError || undefined} aria-describedby={authError ? 'calendar-connection-problem' : undefined} /></label>
      {authError && alert}
      <div className="record-controls">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Discovering calendars…' : 'Connect'}</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => { clearProblem(); account ? onScreen('manage') : onClose(); }}>Cancel</button>
      </div>
    </form> : account && sync && <>
      {account.provider !== 'local' && <CalendarSyncStatus sync={sync} compact />}
      <div className="editor calendar-management-content">
      {account.calendars.length ? <fieldset className="calendar-selection">
        <legend>Show in calendar</legend>
        {account.calendars.map((calendar) => <ManagedCalendarRow key={calendar.url} calendar={calendar} busy={busy}
          onChange={(preference) => changeCalendar(calendar.url, preference)} />)}
      </fieldset> : <p className="empty">No event calendars found.</p>}
      {account.provider !== 'local' && <details className="connection-details">
        <summary>Connection options</summary>
        <div className="connection-info">
          <p className="sync-endpoint">{account.endpoint}</p>
          {account.username && <p>Username · {account.username}</p>}
          {sync.cache.lastRefresh !== undefined && <p>Last sync · {formatDateTime(new Date(sync.cache.lastRefresh))}</p>}
        </div>
        <div className="connection-actions">
          <button type="button" className="text-button" disabled={busy} onClick={() => void perform(async () => onUpdate(await refreshCalendars(account, others)))}>Refresh calendars</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => { setProblem(''); onScreen('connect'); }}>Change connection</button>
        </div>
        <button type="button" className="text-button" disabled={busy} onClick={() => {
          setProblem('');
          setConfirmDisconnect(true);
        }}>Disconnect account</button>
      </details>}
      </div>
      {confirmDisconnect ? <CompactDialog title="Disconnect account?" busy={busy} onCancel={() => setConfirmDisconnect(false)}>
        <p>{calendarAccountLabel(account)}</p>
        {sync.cache.changes.length > 0 && <p>Pending calendar changes stay on this device. Reconnect this account to sync them.</p>}
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="record-controls">
          <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDisconnect(false)}>Keep connection</button>
          <button type="button" className="primary danger-button" disabled={busy} onClick={() => void perform(async () => {
            await disconnectCalendars(account);
            onUpdate(null);
            onClose();
          })}>Confirm disconnect</button>
        </div>
      </CompactDialog> : <footer className="calendar-management-footer">
        <button type="button" className="primary" data-android-back disabled={busy} onClick={onClose}>Done</button>
      </footer>}
    </>}
  </dialog>;
}

function ManagedCalendarRow({ calendar, busy, onChange }: { calendar: CalendarCollection; busy: boolean;
  onChange: (preference: CalendarPreference) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const override = calendarColorOverride(calendar.colorOverride);
  const writable = canWriteCalendar(calendar);
  function closeMenu(menu: HTMLDetailsElement, restore = true) {
    menu.open = false;
    const control = restore ? menu.querySelector('summary') : row.current?.querySelector<HTMLInputElement>('input[type="color"]');
    control?.focus({ preventScroll: true });
  }
  return <div className="managed-calendar-row" ref={row}>
    <label className="managed-calendar-visibility">
      <input type="checkbox" aria-label={`Show ${calendar.name}`} checked={calendar.visible} disabled={busy}
        onChange={(event) => onChange({ visible: event.currentTarget.checked })} />
    </label>
    <CalendarName name={calendar.name} />
    <small className="managed-calendar-access">{!writable && (calendar.access === 'writable' ? 'Read-only' : accessLabels[calendar.access])}</small>
    <div>{(calendar.access === 'writable' || override) && <details className="row-menu managed-calendar-menu"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }} onKeyDown={(event) => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault();
        event.stopPropagation();
        closeMenu(event.currentTarget);
      }}>
      <summary aria-label={`Actions for ${calendar.name}`}>⋯</summary>
      <div className="row-menu-content">
        {calendar.access === 'writable' && <button type="button" className="text-button" disabled={busy} onClick={(event) => {
          closeMenu(event.currentTarget.closest('details')!);
          onChange({ mode: writable ? 'read-only' : 'read-write' });
        }}>{writable ? 'Make read-only' : 'Allow editing'}</button>}
        {override && <button type="button" className="text-button" disabled={busy} onClick={(event) => {
          closeMenu(event.currentTarget.closest('details')!, calendar.access === 'writable');
          onChange({ colorOverride: undefined });
        }}>Reset color</button>}
      </div>
    </details>}</div>
    <CalendarColorSwatch name={calendar.name} color={calendarDisplayColor(calendar)} disabled={busy}
      onChange={(colorOverride) => onChange({ colorOverride })} />
  </div>;
}

function CalendarName({ name, color }: { name: string; color?: string }) {
  return <span className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{name}</span>;
}
