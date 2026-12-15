// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef, useState } from 'react';
import { calendarDisplayColor, calendarGroups, canWriteCalendar } from '../../calendar/calendars.ts';
import { Select } from '../../design/Select.tsx';
import { CalendarConnection } from './CalendarHome.tsx';
import type { CalendarCollection } from '../../calendar/calendars.ts';
import { useCalendar } from './CalendarContext.tsx';
import type { CalendarSource } from './CalendarContext.tsx';

/**
 * Shows or hides calendars from inside the calendar, one tap each (DS-CAL-02).
 * A choice is saved at once and applies everywhere: Home, the calendar views, search and reminders.
 */
export function CalendarVisibilityButton() {
  const calendar = useCalendar();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const all = calendar?.account?.calendars ?? [];
  if (!calendar) return null;
  const shown = all.filter(({ visible }) => visible).length;
  return <>
    <button type="button" ref={trigger} className="text-button calendar-visibility-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {all.length ? `Calendars · ${shown === all.length ? 'all shown' : `${shown} of ${all.length} shown`}` : 'Calendars'}
    </button>
    {open && <CalendarVisibilityDialog onClose={() => setOpen(false)} trigger={trigger.current} />}
  </>;
}

function CalendarVisibilityDialog({ onClose, trigger }: { onClose: () => void; trigger: HTMLButtonElement | null }) {
  const calendar = useCalendar();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [managing, setManaging] = useState(false);
  const [adding, setAdding] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const manageTrigger = useRef<HTMLButtonElement>(null);
  const returningToVisibility = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); if (trigger?.isConnected) trigger.focus(); };
  }, [trigger]);

  useEffect(() => {
    if (returningToVisibility.current && !managing) {
      returningToVisibility.current = false;
      manageTrigger.current?.focus();
    } else heading.current?.focus();
  }, [managing]);

  if (!calendar) return null;
  const sources = calendar.sources.filter((source) => source.account?.calendars.length);
  const several = sources.length > 1 || sources.some((source) => source.account?.provider === 'android');
  const writable = calendar.account?.calendars.filter((entry) => entry.visible && canWriteCalendar(entry)) ?? [];
  // Grouped by account, a calendar needs no account in its name; alone, the combined name tells accounts apart.
  const names = new Map(several ? [] : calendar.account?.calendars.map(({ url, name }) => [url, name]));

  function change(source: CalendarSource, visible: (entry: CalendarCollection) => boolean) {
    const account = source.account;
    if (!account || busy) return;
    setBusy(true);
    setProblem('');
    void calendar!.saveCalendars(source, account.calendars.map((entry) => ({ ...entry, visible: visible(entry) })))
      .catch((failure) => setProblem(failure instanceof Error ? failure.message : 'The calendar could not be updated.'))
      .finally(() => setBusy(false));
  }

  function goBack() {
    if (busy) return;
    if (managing) {
      returningToVisibility.current = true;
      setProblem('');
      setManaging(false);
    } else onClose();
  }

  return <dialog className="calendar-dialog calendar-dialog-manage calendar-visibility" ref={dialog} aria-labelledby="calendar-visibility-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    goBack();
  }}>
    <h2 id="calendar-visibility-title" ref={heading} tabIndex={-1}>{managing ? 'Manage calendars' : 'Show calendars'}</h2>
    {problem && <p className="error" role="alert">{problem}</p>}
    {managing ? <div key="manage" className="editor calendar-management-content">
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
    </div> : <div key="visibility" className="editor calendar-management-content">
      {sources.flatMap((source) => {
        const account = source.account!;
        return calendarGroups(account).map(({ label, entries }) => {
          const shown = entries.filter(({ visible }) => visible).length;
          const members = new Set(entries.map(({ url }) => url));
          return <fieldset key={`${source.key}:${label}`} className="calendar-selection">
            {several ? <legend className="calendar-account-choice">
              <label className="calendar-choice">
                <input type="checkbox" checked={shown === entries.length} disabled={busy}
                  ref={(input) => { if (input) input.indeterminate = shown > 0 && shown < entries.length; }}
                  onChange={(event) => { const visible = event.currentTarget.checked; change(source, (entry) => members.has(entry.url) ? visible : entry.visible); }} />
                <span>{label}</span>
              </label>
            </legend> : <legend>Calendars</legend>}
            {entries.map((entry) => {
              const color = calendarDisplayColor(entry);
              return <label key={entry.url} className="calendar-choice">
                <input type="checkbox" checked={entry.visible} disabled={busy}
                  onChange={(event) => { const visible = event.currentTarget.checked; change(source, (item) => item.url === entry.url ? visible : item.visible); }} />
                <span><span className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{names.get(entry.url) ?? entry.name}</span>
                  {!canWriteCalendar(entry) && <small className="calendar-source-label">Read-only</small>}</span>
              </label>;
            })}
          </fieldset>;
        });
      })}
      {!sources.length && <p>No calendars connected.</p>}
    </div>}
    {managing ? <footer key="manage-footer" className="calendar-management-footer">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={goBack}>Back</button>
      <button type="button" className="primary" ref={addTrigger} disabled={busy} onClick={() => setAdding(true)}>Add calendar</button>
    </footer> : <footer key="visibility-footer" className="calendar-management-footer">
      <button type="button" className="text-button" ref={manageTrigger} disabled={busy}
        onClick={() => { setProblem(''); setManaging(true); }}>Manage calendars</button>
      <button type="button" className="primary" data-android-back disabled={busy} onClick={goBack}>Done</button>
    </footer>}
    {adding && <CalendarConnection trigger={addTrigger.current} onClose={() => setAdding(false)} onDone={() => setAdding(false)} />}
  </dialog>;
}
