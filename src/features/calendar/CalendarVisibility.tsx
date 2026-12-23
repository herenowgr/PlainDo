// SPDX-License-Identifier: MIT
import { ListFilter, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { calendarAccountLabel, calendarDisplayColor, calendarGroups, canWriteCalendar } from '../../calendar/calendars.ts';
import { Select } from '../../design/Select.tsx';
import { CalendarConnection } from './CalendarHome.tsx';
import type { CalendarCollection } from '../../calendar/calendars.ts';
import { useCalendar } from './CalendarContext.tsx';
import type { CalendarSource } from './CalendarContext.tsx';

const desktopCalendarOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function calendarVisibilityLabel(shown: number, total: number) {
  if (!total) return 'Calendars';
  return `Calendars · ${shown === total ? 'all shown' : `${shown} of ${total} shown`}`;
}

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

/** Android: every calendar by name at the bottom of each view, one tap shows or hides it (DS-CAL-08). */
export function CalendarStrip() {
  const calendar = useCalendar();
  const { change, problem } = useVisibilityChange();
  // The combined name tells accounts apart when two calendars share one.
  const names = new Map((calendar?.account?.calendars ?? []).map(({ url, name }) => [url, name]));
  const entries = (calendar?.sources ?? []).flatMap((source) => source.account
    ? calendarGroups(source.account).flatMap((group) => group.entries.map((entry) => ({ source, entry }))) : []);
  if (entries.length < 2) return null;
  return <div className="calendar-strip">
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="calendar-strip-names" role="group" aria-label="Show calendars">
      {entries.map(({ source, entry }) => <button key={`${source.key} ${entry.url}`} type="button" aria-pressed={entry.visible}
        style={{ '--event-color': calendarDisplayColor(entry) } as CSSProperties}
        onClick={() => change(source, (item) => item.url === entry.url ? !item.visible : item.visible)}>
        <span>{names.get(entry.url) ?? entry.name}</span>
      </button>)}
    </div>
  </div>;
}

/**
 * Android: one icon of the calendar header holds the views, and shows or hides calendars, one tap each (DS-CAL-02, DS-CAL-07).
 * A choice is saved at once and applies everywhere: Home, the calendar views, search and reminders.
 */
export function CalendarMenu({ views }: { views: (close: () => void) => ReactNode }) {
  const calendar = useCalendar();
  const [managing, setManaging] = useState(false);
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
          setManaging(true);
        }}><Settings2 aria-hidden size={20} />Manage calendars</button>
      </div>
    </details>
    {managing && <ManageCalendarsDialog onClose={() => setManaging(false)} trigger={trigger.current} />}
  </>;
}

export function DesktopCalendarVisibility({ onManage, inline = false, showCount = false }: {
  onManage?: () => void;
  inline?: boolean;
  showCount?: boolean;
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
  const all = groups.flatMap(({ entries }) => entries);
  const shown = all.filter(({ visible }) => visible);
  if (!all.length) return null;
  const label = showCount ? calendarVisibilityLabel(shown.length, all.length)
    : shown.length === all.length ? 'All calendars' : shown.length === 1 ? shown[0]!.name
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
    return <label key={entry.url} className={nested ? 'desktop-calendar-entry' : undefined}>
      <input type="checkbox" checked={entry.visible} onChange={(event) => void toggle([source], event.currentTarget.checked, entry.url)} />
      <span className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{entry.name}</span>
      {calendar.account?.defaultCalendar === entry.url && <small>Default</small>}
      {!canWriteCalendar(entry) && <small>Read-only</small>}
    </label>;
  };
  const options = <>
    <fieldset aria-label="Visible calendars" disabled={!inline && busy} aria-disabled={inline && busy || undefined} aria-busy={inline && busy || undefined}>
      <label><input type="checkbox" checked={shown.length === all.length}
        ref={(input) => { if (input) input.indeterminate = shown.length > 0 && shown.length < all.length; }}
        onChange={(event) => void toggle(groups.map(({ source }) => source), event.currentTarget.checked)} />All calendars</label>
      {groups.map(({ source, local, label: name, entries }) => {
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
  return <details className="desktop-calendar-visibility">
    <summary>{label}</summary>
    {options}
    {onManage && <button type="button" className="text-button calendar-visibility-button" onClick={onManage}>Manage calendars</button>}
  </details>;
}

function ManageCalendarsDialog({ onClose, trigger }: { onClose: () => void; trigger: HTMLElement | null }) {
  const calendar = useCalendar();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [adding, setAdding] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); if (trigger?.isConnected) trigger.focus(); };
  }, [trigger]);

  useEffect(() => { heading.current?.focus(); }, []);

  if (!calendar) return null;
  const writable = calendar.account?.calendars.filter((entry) => entry.visible && canWriteCalendar(entry)) ?? [];

  return <dialog className="calendar-dialog calendar-dialog-manage calendar-visibility" ref={dialog} aria-labelledby="calendar-visibility-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!busy) onClose();
  }}>
    <h2 id="calendar-visibility-title" ref={heading} tabIndex={-1}>Manage calendars</h2>
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="editor calendar-management-content">
      <label className="calendar-default-field">Default calendar
        <Select label="Default calendar" disabled={busy || !writable.length} value={calendar.account?.defaultCalendar ?? ''}
          onChange={(url) => {
            const source = calendar.sourceFor(url);
            if (!source?.account) return;
            setBusy(true);
            setProblem('');
            void calendar.saveCalendars(source, source.account.calendars, url)
              .catch((failure) => setProblem(failure instanceof Error ? failure.message : 'The default calendar could not be saved.'))
              .finally(() => setBusy(false));
          }}>
          {!writable.length && <option value="">No writable calendar selected</option>}
          {writable.map(({ url, name, sourceLabel }) => <option key={url} value={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
        </Select>
      </label>
    </div>
    <footer className="calendar-management-footer">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={onClose}>Back</button>
      <button type="button" className="primary" ref={addTrigger}
        disabled={busy} onClick={() => setAdding(true)}>Add calendar</button>
    </footer>
    {adding && <CalendarConnection trigger={addTrigger.current} onClose={() => setAdding(false)} onDone={() => setAdding(false)} />}
  </dialog>;
}
