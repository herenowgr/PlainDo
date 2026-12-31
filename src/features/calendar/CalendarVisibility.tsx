// SPDX-License-Identifier: MIT
import { ChevronDown, ListFilter, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { SettingsRow } from '../../design/SettingsRow.tsx';
import { calendarAccountLabel, calendarDisplayColor, calendarGroups, canWriteCalendar } from '../../calendar/calendars.ts';
import { calendarStripKey, saveCalendarInStrip, useHiddenStripCalendars } from '../../calendar/stripPreferences.ts';
import { CalendarConnection } from './CalendarHome.tsx';
import type { CalendarCollection } from '../../calendar/calendars.ts';
import { isDesktop } from '../../platform/windows.ts';
import { useCalendar } from './CalendarContext.tsx';
import type { CalendarSource } from './CalendarContext.tsx';

const desktopCalendarOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function useVisibilityChange() {
  const calendar = useCalendar();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  function change(source: CalendarSource, visible: (entry: CalendarCollection) => boolean) {
    const account = source.account;
    if (!calendar || !account || busy) return;
    setBusy(true);
    setProblem('');
    void calendar.saveCalendars(source, account.calendars.map((entry) => ({ ...entry, visible: visible(entry) })))
      .catch((failure) => setProblem(failure instanceof Error ? failure.message : 'The calendar could not be updated.'))
      .finally(() => setBusy(false));
  }
  return { change, busy, problem };
}

function useCalendarStripEntries() {
  const calendar = useCalendar();
  const names = new Map((calendar?.account?.calendars ?? []).map(({ url, name }) => [url, name]));
  return (calendar?.sources ?? []).flatMap((source) => {
    const { account } = source;
    if (!account) return [];
    return calendarGroups(account).flatMap(({ entries }) => entries.filter(({ url }) => isDesktop || calendar?.sourceFor(url) === source)
      .map((entry) => ({ source, entry, key: calendarStripKey(account, entry.url),
        name: names.get(entry.url) ?? entry.name })));
  });
}

export function CalendarStripSettings() {
  const entries = useCalendarStripEntries();
  const hidden = useHiddenStripCalendars();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  const group = useId();
  if (!entries.length) return null;
  return <div className="calendar-strip-setting">
    <button className="list-link settings-row-trigger" type="button" aria-expanded={open} aria-controls={group}
      onClick={() => setOpen(!open)}>
      <SettingsRow label="Calendar strip" value="" />
    </button>
    <fieldset id={group} className="calendar-selection calendar-strip-settings" aria-label="Show in calendar strip" hidden={!open}>
      {entries.map(({ key, name }) => <label className="calendar-choice" key={key}>
        <input type="checkbox" checked={!hidden.has(key)} onChange={(event) => {
          try {
            saveCalendarInStrip(key, event.currentTarget.checked);
            setProblem('');
          } catch {
            setProblem('Calendar strip settings could not be saved.');
          }
        }} />
        <span>{name}</span>
      </label>)}
      {problem && <p className="error" role="alert">{problem}</p>}
    </fieldset>
  </div>;
}

/** Android: each chosen calendar at the bottom of a view, one tap shows or hides its events. */
export function CalendarStrip() {
  const hidden = useHiddenStripCalendars();
  const entries = useCalendarStripEntries().filter(({ key }) => isDesktop || !hidden.has(key));
  const { change, busy, problem } = useVisibilityChange();
  const [taps, setTaps] = useState<string[]>([]);
  // Apply quick taps to the latest saved settings, never to the previous account revision.
  useEffect(() => {
    if (busy || !taps.length) return;
    const target = entries.find(({ key }) => key === taps[0]);
    setTaps(taps.slice(1));
    if (target) change(target.source, item => item.url === target.entry.url ? !item.visible : item.visible);
  }, [busy, taps, entries, change]);
  if (entries.length < (isDesktop ? 2 : 1)) return null;
  return <div className="calendar-strip">
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="calendar-strip-names" role="group" aria-label="Show calendars">
      {entries.map(({ entry, key, name }) => <button key={key} type="button" aria-pressed={entry.visible}
        style={{ '--event-color': calendarDisplayColor(entry) } as CSSProperties}
        onClick={() => setTaps(current => [...current, key])}>
        <span>{name}</span>
      </button>)}
    </div>
  </div>;
}

// @design-system FC-17925
/**
 * Android: one icon of the calendar header holds the views, and shows or hides calendars, one tap each (DS-CAL-02, DS-CAL-07).
 * A choice is saved at once and applies everywhere: Home, the calendar views, search and reminders.
 */
export function CalendarMenu({ views }: { views: (close: () => void) => ReactNode }) {
  const calendar = useCalendar();
  const [adding, setAdding] = useState(false);
  const { change, busy, problem } = useVisibilityChange();
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  if (!calendar) return null;
  const all = calendar.account?.calendars ?? [];
  const shownCount = all.filter(({ visible }) => visible).length;
  const sources = calendar.sources.filter((source) => source.account?.calendars.length);
  const several = sources.length > 1 || sources.some((source) => source.account?.provider === 'android');
  // Grouped by account, a calendar needs no account in its name; alone, the combined name tells accounts apart.
  const names = new Map(several ? [] : all.map(({ url, name }) => [url, name]));

  return <>
    <details className="row-menu calendar-visibility-menu" ref={menu}>
      <summary ref={trigger} data-hidden-calendars={shownCount < all.length || undefined}
        aria-label={shownCount < all.length ? `Views and calendars, ${shownCount} of ${all.length} calendars shown` : 'Views and calendars'}><ListFilter aria-hidden size={20} /></summary>
      <div className="row-menu-content">
        {views(() => {
          if (menu.current) menu.current.open = false;
          trigger.current?.focus({ preventScroll: true });
        })}
        <p className="calendar-menu-label">Show calendars</p>
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="calendar-visibility-options">
          {sources.flatMap((source) => {
            const account = source.account!;
            return calendarGroups(account).map(({ label, entries }) => {
              const shown = entries.filter(({ visible }) => visible).length;
              const members = new Set(entries.map(({ url }) => url));
              return <fieldset key={`${source.key}:${label}`} className="calendar-selection" aria-label={several ? undefined : 'Calendars'}>
                {several && <legend className="calendar-account-choice">
                  <label className="calendar-choice">
                    <input type="checkbox" checked={shown === entries.length} disabled={busy}
                      ref={(input) => { if (input) input.indeterminate = shown > 0 && shown < entries.length; }}
                      onChange={(event) => { const visible = event.currentTarget.checked; change(source, (entry) => members.has(entry.url) ? visible : entry.visible); }} />
                    <span>{label}</span>
                  </label>
                </legend>}
                {entries.map((entry) => {
                  const color = calendarDisplayColor(entry);
                  return <label key={entry.url} className="calendar-choice">
                    <input type="checkbox" checked={entry.visible} disabled={busy}
                      onChange={(event) => { const visible = event.currentTarget.checked; change(source, (item) => item.url === entry.url ? visible : item.visible); }} />
                    <span>{names.get(entry.url) ?? entry.name}
                      {!canWriteCalendar(entry) && <small className="calendar-source-label">Read-only</small>}</span>
                    {color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}
                  </label>;
                })}
              </fieldset>;
            });
          })}
        </div>
        <button type="button" className="text-button" onClick={() => {
          if (menu.current) menu.current.open = false;
          setAdding(true);
        }}><Plus aria-hidden size={20} />Add calendar</button>
      </div>
    </details>
    {adding && <CalendarConnection trigger={trigger.current}
      onClose={() => setAdding(false)} onDone={() => setAdding(false)} />}
  </>;
}

export function DesktopCalendarVisibility({ inline = false, fullPage = false }: {
  inline?: boolean;
  fullPage?: boolean;
} = {}) {
  const calendar = useCalendar();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  if (!calendar) return null;
  const groups = calendar.sources.flatMap((source) => {
    const account = source.account;
    if (!account?.calendars.length) return [];
    return [{ source, local: account.provider === 'local', label: calendarAccountLabel(account),
      entries: [...account.calendars].sort((a, b) => desktopCalendarOrder.compare(a.name, b.name) || a.url.localeCompare(b.url)) }];
  }).sort((a, b) => Number(b.local) - Number(a.local) || desktopCalendarOrder.compare(a.label, b.label) || a.source.key.localeCompare(b.source.key));
  const names = new Map((fullPage ? calendar.account?.calendars ?? [] : []).map(({ url, name }) => [url, name]));
  const flat = fullPage ? groups.flatMap(({ source, entries }) => entries
    .filter(({ url }) => names.has(url) && calendar.sourceFor(url) === source)
    .map((entry) => ({ source, entry }))) : [];
  const all = fullPage ? flat.map(({ entry }) => entry) : groups.flatMap(({ entries }) => entries);
  const shown = all.filter(({ visible }) => visible);
  if (!all.length) return null;
  const label = shown.length === all.length ? 'All calendars' : shown.length === 1 ? shown[0]!.name
      : shown.length ? `${shown.length} calendars` : 'No calendars';
  async function toggle(targets: CalendarSource[], value: boolean, url?: string) {
    if (!calendar || saving.current) return;
    saving.current = true;
    setBusy(true);
    setProblem('');
    const failures: string[] = [];
    try {
      for (const source of targets) {
        const account = source.account;
        if (!account) continue;
        const entries = account.calendars.map((entry) => (!url || entry.url === url) && entry.visible !== value
          ? { ...entry, visible: value } : entry);
        if (entries.every((entry, index) => entry === account.calendars[index])) continue;
        try {
          await calendar.saveCalendars(source, entries);
        } catch (error) {
          const label = calendarAccountLabel(account);
          failures.push(error instanceof Error && error.message ? `${label}: ${error.message}` : label);
        }
      }
      if (failures.length) setProblem(`Calendar visibility could not be saved for ${failures.join(' · ')}`);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const calendarOption = (source: CalendarSource, entry: CalendarCollection, nested: boolean) => {
    const color = calendarDisplayColor(entry);
    return <label key={`${source.key} ${entry.url}`} className={nested ? 'desktop-calendar-entry' : undefined}>
      <input type="checkbox" checked={entry.visible} onChange={(event) => void toggle([source], event.currentTarget.checked, entry.url)} />
      <span className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{names.get(entry.url) ?? entry.name}</span>
      {!fullPage && calendar.account?.defaultCalendar === entry.url && <small>Default</small>}
      {!fullPage && !canWriteCalendar(entry) && <small>Read-only</small>}
    </label>;
  };
  const keepFocusWhileSaving = inline || fullPage;
  const options = <>
    <fieldset aria-label="Visible calendars" disabled={!keepFocusWhileSaving && busy}
      aria-disabled={keepFocusWhileSaving && busy || undefined} aria-busy={keepFocusWhileSaving && busy || undefined}>
      <label><input type="checkbox" checked={shown.length === all.length}
        ref={(input) => { if (input) input.indeterminate = shown.length > 0 && shown.length < all.length; }}
        onChange={(event) => void toggle(groups.map(({ source }) => source), event.currentTarget.checked)} />All calendars</label>
      {fullPage ? flat.map(({ source, entry }) => calendarOption(source, entry, false))
        : groups.map(({ source, local, label: name, entries }) => {
        if (local && entries.length === 1 && entries[0]!.name === name) return calendarOption(source, entries[0]!, false);
        const visible = entries.filter(({ visible }) => visible).length;
        return <div key={source.key} role="group" aria-label={name}>
          <label><input type="checkbox" checked={visible === entries.length}
            ref={(input) => { if (input) input.indeterminate = visible > 0 && visible < entries.length; }}
            onChange={(event) => void toggle([source], event.currentTarget.checked)} />{name}</label>
          {entries.map((entry) => calendarOption(source, entry, true))}
        </div>;
      })}
    </fieldset>
    {problem && <p className="error" role="alert">{problem}</p>}
  </>;
  if (inline) return <section className="desktop-calendar-visibility desktop-settings-calendars" aria-labelledby="desktop-settings-visible-calendars">
    <h3 id="desktop-settings-visible-calendars">Visible calendars</h3>
    {options}
  </section>;
  if (fullPage) return <details className="row-menu desktop-calendar-visibility desktop-main-calendar-picker" onToggle={({ currentTarget }) => {
    if (!currentTarget.open) return;
    const trigger = currentTarget.querySelector('summary')!;
    const bounds = trigger.getBoundingClientRect();
    const scale = bounds.height / trigger.offsetHeight;
    const below = window.innerHeight - bounds.bottom;
    const above = bounds.top;
    const openAbove = below < 280 * scale && above > below;
    const left = bounds.right;
    const right = window.innerWidth - bounds.left;
    const alignStart = left < 220 * scale && right > left;
    currentTarget.toggleAttribute('data-align-start', alignStart);
    currentTarget.toggleAttribute('data-open-above', openAbove);
    currentTarget.style.setProperty('--picker-width', `${Math.floor(((alignStart ? right : left) - 12) / scale)}px`);
    currentTarget.style.setProperty('--picker-height', `${Math.floor(((openAbove ? above : below) - 12) / scale)}px`);
  }}>
    <summary className="text-button">Calendars <ChevronDown aria-hidden size={14} /></summary>
    <div className="row-menu-content">{options}</div>
  </details>;
  return <details className="desktop-calendar-visibility">
    <summary>{label}</summary>
    {options}
  </details>;
}
