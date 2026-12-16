// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { hasAndroidProviderReminders, isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import { ChevronDown } from 'lucide-react';
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Select } from '../../design/Select.tsx';
import { deviceTimeZone, editCalendarEvent, emptyEventDraft, newCalendarEvent } from '../../calendar/events.ts';
import { canMoveEventToList } from '../../application/calendarTransfers.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import { calendarAccountLabel, calendarDisplayColor, canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount, CalendarCollection } from '../../calendar/calendars.ts';
import type { CalendarSync } from './useCalendarSync.ts';
import { useCalendarTransfers } from './CalendarTransferContext.tsx';
import { useCalendar } from './CalendarContext.tsx';
import { pickAndroidTime, supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { canMoveCalendarEvent, fitsAndroidCalendar } from '../../sync/caldav/moves.ts';
import { ReminderFields } from './ReminderFields.tsx';

const frequencies = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' } as const;
type Scope = 'series' | 'instance';
const eventDateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function eventEditRestriction(event: CalendarOccurrence, calendar?: CalendarCollection) {
  if (!calendar) return 'This calendar is unavailable.';
  if (!canWriteCalendar(calendar)) return 'This calendar is read-only.';
  if (event.source.transferring) return 'A transfer is in progress.';
  if (event.source.conflicted) return 'Resolve the sync conflict before editing.';
  if (event.writable) return;
  if (event.editRestriction === 'version') return 'PlainDo needs a current server version before it can edit this event.';
  if (event.editRestriction === 'zone') return 'PlainDo does not recognize the time zone of this event, so it shows the time as written and cannot edit it.';
  if (event.editRestriction === 'schedule') return 'This event has scheduling information that PlainDo cannot edit.';
  return 'PlainDo cannot edit this event format.';
}

export function EventEditor({ account, event, date, onCancel, onSave, saveEvent, backLabel = 'Back to calendar', initialDraft, transfer, versionCheck, fieldLoss, mobileTransfer = false }: {
  account: CalendarAccount; event?: CalendarOccurrence; date: string; onCancel: () => void;
  onSave: () => void; saveEvent: CalendarSync['save'];
  backLabel?: string;
  initialDraft?: EventDraft;
  transfer?: (id: string, draft: EventDraft) => Promise<void>;
  fieldLoss?: readonly string[];
  mobileTransfer?: boolean;
  versionCheck?: { busy: boolean; error?: string; retry: () => void };
}) {
  const transfers = useCalendarTransfers();
  const [id] = useState(() => crypto.randomUUID());
  const [scope, setScope] = useState<Scope>(event?.recurrence ? 'instance' : 'series');
  const [drafts, setDrafts] = useState(() => ({
    series: event?.series ?? initialDraft ?? emptyEventDraft(date, account.defaultCalendar ?? ''),
    instance: event?.draft ?? initialDraft ?? emptyEventDraft(date, account.defaultCalendar ?? ''),
  }));
  const [problem, setProblem] = useState('');
  // DS-FORM-02: a problem that belongs to one field is shown under it and the field gets focus.
  const [problemField, setProblemField] = useState<EventField>();
  const formId = useId();
  const fieldLossHeading = useRef<HTMLHeadingElement>(null);
  const confirmsMobileFields = mobileTransfer && !!fieldLoss?.length;
  useEffect(() => {
    if (confirmsMobileFields) fieldLossHeading.current?.focus();
  }, [confirmsMobileFields]);
  const fieldId = (field: EventField) => `${formId}-${field}`;
  const fieldProps = (field: EventField) => problemField === field
    ? { id: fieldId(field), 'aria-invalid': true as const, 'aria-describedby': `${fieldId(field)}-error` }
    : { id: fieldId(field) };
  const fieldMessage = (field: EventField) => problem && problemField === field
    ? <p className="error field-error" id={`${fieldId(field)}-error`} role="alert">{problem}</p> : null;
  const [busy, setBusy] = useState(false);
  const choosingTime = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const calendarState = useCalendar();
  const draft = drafts[scope];
  const providerReminders = !!event && isAndroidCalendarAddress(event.source.calendar) && hasAndroidProviderReminders(event.source.data);
  const canMove = !!event && !!calendarState && !draft.repeat && canMoveCalendarEvent(event);
  const writable = account.calendars.filter((calendar) => calendar.visible && canWriteCalendar(calendar) &&
    (!canMove || calendar.url === event.source.calendar || !isAndroidCalendarAddress(calendar.url) || fitsAndroidCalendar(event.source.data)));
  // With several accounts, the calendar choice is grouped by account.
  const sources = calendarState?.sources;
  const groups = (sources ?? []).flatMap((source) => {
    // Grouped by account, show each calendar under its own name.
    const owned = source.account?.calendars.filter(({ url }) => writable.some((entry) => entry.url === url));
    return owned?.length ? [{ key: source.key, label: calendarAccountLabel(source.account!), calendars: owned }] : [];
  });
  const calendar = account.calendars.find(({ url }) => url === (event?.source.calendar ?? drafts.series.calendar));
  const restriction = event && eventEditRestriction(event, calendar);
  const editing = !restriction;
  const canTransferToList = !!event && !!transfers && !event.source.transferring;
  const copyToList = !event || !!restriction || !canMoveEventToList(event);
  const moving = !!event && draft.calendar !== event.source.calendar;

  function fail(message: string) {
    const field = eventProblemField(message, draft.allDay);
    setProblem(message);
    setProblemField(field);
    if (field) requestAnimationFrame(() => document.getElementById(fieldId(field))?.focus());
  }

  function update(patch: Partial<EventDraft>) {
    if (problemField) { setProblem(''); setProblemField(undefined); }
    setDrafts((previous) => ({ ...previous, [scope]: { ...previous[scope], ...patch } }));
  }

  function updateStart(start: string) {
    const old = Date.parse(`${draft.date}T${draft.start}Z`);
    const next = Date.parse(`${draft.date}T${start}Z`);
    const end = Date.parse(`${draft.endDate}T${draft.end}Z`);
    if ([old, next, end].every(Number.isFinite)) {
      const shifted = new Date(end + next - old).toISOString();
      update({ start, endDate: shifted.slice(0, 10), end: shifted.slice(11, 16) });
    } else update({ start });
  }

  function timeField(field: 'start' | 'end', label: string, change: (time: string) => void) {
    const value = draft[field];
    return <label>{label}{supportsAndroidCalendar() ?
      <button {...fieldProps(field)} type="button" className="select-trigger" aria-haspopup="dialog"
        aria-label={`${label}: ${value.slice(0, 5)}`} disabled={busy} onClick={async () => {
          if (choosingTime.current) return;
          choosingTime.current = true;
          try {
            const time = await pickAndroidTime(label, value);
            if (time !== undefined && time !== value) change(time);
          } catch { fail('Could not open the time picker.'); }
          finally { choosingTime.current = false; }
        }}>
        <span>{value.slice(0, 5)}</span><ChevronDown aria-hidden size={16} />
      </button> :
      <input {...fieldProps(field)} type="time" value={value} required onChange={(e) => change(e.currentTarget.value)} />
    }</label>;
  }

  async function save(removing = false) {
    if (busy || !editing) return;
    setBusy(true);
    setProblem('');
    setProblemField(undefined);
    try {
      if (transfer) await transfer(id, draft);
      else if (!removing && moving && event && calendarState) await calendarState.moves.move(event, draft);
      else if (event) await saveEvent({ source: event.source, data: editCalendarEvent(event, scope, removing ? null : draft) });
      else await saveEvent({ calendar: draft.calendar, id, data: newCalendarEvent(draft, id) });
      onSave();
    } catch (failure) { fail(failure instanceof Error ? failure.message : 'The event could not be saved.'); }
    finally { setBusy(false); }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!event && !draft.calendar) { fail('Choose a calendar.'); return; }
    void save();
  }

  if (event && restriction) {
    const color = calendar && calendarDisplayColor(calendar);
    const date = eventDateLabel.format(new Date(`${event.date}T00:00:00Z`));
    const lastDate = event.lastDate !== event.date && eventDateLabel.format(new Date(`${event.lastDate}T00:00:00Z`));
    return <div className="calendar-readonly">
      <h2 id="event-editor-title">{event.title}</h2>
      {calendar && <p className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{calendar.name}</p>}
      <p className="calendar-event-when">{date}{lastDate && ` – ${lastDate}`} · {event.allDay ? 'All day' : `${event.time}–${event.endTime}`}</p>
      {draft.location && <p>{draft.location}</p>}
      {draft.notes && <p className="calendar-notes">{draft.notes}</p>}
      {/^(https?):\/\//iu.test(draft.url) && <a href={draft.url} target="_blank" rel="noreferrer">{draft.url}</a>}
      <p className="calendar-event-restriction" role={versionCheck ? versionCheck.busy ? 'status' : 'alert' : undefined}>
        {versionCheck?.busy ? 'Checking the server version…' : versionCheck?.error ?? restriction}
      </p>
      <div className="record-controls calendar-preview-actions">
        {versionCheck && !versionCheck.busy &&
          <button type="button" className="text-button" onClick={versionCheck.retry}>Try again</button>}
        {canTransferToList && <button type="button" className="text-button"
          onClick={() => { onCancel(); transfers!.moveToList(event, true); }}>Copy to list</button>}
        <button type="button" className="text-button" data-android-back onClick={onCancel}>{backLabel}</button>
      </div>
    </div>;
  }

  const lossHeadingId = mobileTransfer ? `${formId}-field-loss` : 'desktop-calendar-field-loss';
  const confirmFields = fieldLoss?.length ? <section
      className={mobileTransfer ? 'calendar-field-loss' : 'desktop-calendar-field-loss'} aria-labelledby={lossHeadingId}>
      <h3 id={lossHeadingId} ref={fieldLossHeading} tabIndex={-1}>Task fields will be lost</h3>
      <p>{mobileTransfer ? 'After Calendar saves the event, PlainDo removes the task from its list. Confirm each field removal.'
        : 'When you select Move, the event replaces the original task and the fields below are removed from that task.'}</p>
      {fieldLoss.map((field, index) => <label key={index}><input type="checkbox" required /> Remove from task: {field}</label>)}
    </section> : null;

  return <form className="calendar-event-editor" onSubmit={submit}
    onInvalid={(event) => (event.target as HTMLElement).closest('details')?.setAttribute('open', '')}>
    <h2 id="event-editor-title">{transfer ? 'Move to Calendar' : event ? 'Edit event' : 'New event'}</h2>
    {!mobileTransfer && confirmFields}
    <div className="editor calendar-editor-fields">
      {mobileTransfer && confirmFields}
      {event?.recurrence && <fieldset className="calendar-selection">
        <legend>Apply changes to</legend>
        {(['instance', 'series'] as const).map((value) => <label key={value} className="calendar-choice">
          <input type="radio" name="event-scope" value={value} checked={scope === value} disabled={busy}
            onChange={() => { setScope(value); setProblem(''); setConfirmDelete(false); }} />
          {value === 'instance' ? 'This event' : 'All events'}
        </label>)}
      </fieldset>}
      <label>Title<input {...fieldProps('title')} value={draft.title} required autoFocus={!fieldLoss?.length} onChange={(e) => update({ title: e.currentTarget.value })} /></label>
      {fieldMessage('title')}
      {calendar && (event && !canMove || writable.length === 1) ? <p className="calendar-event-destination">Calendar · {calendar.name}
        {calendar.sourceLabel && <small className="calendar-source-label">{calendar.sourceLabel}</small>}</p> : <div {...fieldProps('calendar')} tabIndex={-1}><label>Calendar<Select label="Calendar" value={draft.calendar} onChange={(calendar) => update({ calendar })}>
        {!draft.calendar && <option value="">Choose a calendar</option>}
        {groups.length > 1 ? groups.map(({ key, label, calendars }) => <optgroup key={key} label={label}>
          {calendars.map(({ url, name, sourceLabel }) => <option value={url} key={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
        </optgroup>) : writable.map(({ url, name, sourceLabel }) => <option value={url} key={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
      </Select></label>{fieldMessage('calendar')}</div>}
      <label className="confirmation"><input type="checkbox" checked={draft.allDay} onChange={(e) => update({ allDay: e.currentTarget.checked })} /> All day</label>
      <div className="calendar-fields">
        <label>Start date<input {...fieldProps('date')} type="date" value={draft.date} required onChange={(e) => {
          const date = e.currentTarget.value;
          const start = Date.parse(`${draft.date}T00:00:00Z`);
          const next = Date.parse(`${date}T00:00:00Z`);
          const end = Date.parse(`${draft.endDate}T00:00:00Z`);
          update({ date, endDate: [start, next, end].every(Number.isFinite) ? new Date(end + next - start).toISOString().slice(0, 10) : date });
        }} /></label>
        {!draft.allDay && timeField('start', 'Start time', updateStart)}
        <label>End date<input {...fieldProps('endDate')} type="date" value={draft.endDate} min={draft.date} required onChange={(e) => update({ endDate: e.currentTarget.value })} /></label>
        {!draft.allDay && timeField('end', 'End time', (end) => update({ end }))}
      </div>
      {(['date', 'start', 'endDate', 'end'] as const).map((field) => <Fragment key={field}>{fieldMessage(field)}</Fragment>)}
      <details className="record-editor-details">
        <summary>More details</summary>
        <div className="editor">
          {!draft.allDay && <ZoneField value={draft.zone} onChange={(zone) => update({ zone })} />}
          {providerReminders ? <p>Use your calendar app to change reminders or repeat this event.</p> : <>
            {scope === 'series' && !moving && <RepeatField value={draft.repeat} onChange={(repeat) => update({ repeat })} />}
            <ReminderFields key={scope} value={draft.alarm} onChange={(alarm) => update({ alarm })} />
          </>}
          <label>Location<input value={draft.location} onChange={(e) => update({ location: e.currentTarget.value })} /></label>
          <label>Notes<textarea value={draft.notes} rows={3} onChange={(e) => update({ notes: e.currentTarget.value })} /></label>
          <label>URL<input type="url" value={draft.url} onChange={(e) => update({ url: e.currentTarget.value })} /></label>
        </div>
      </details>
    </div>
    <footer className="calendar-editor-footer">
      {problem && !problemField && <p className="error" role="alert">{problem}</p>}
      {confirmDelete ? <div className="record-controls">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={() => setConfirmDelete(false)}>Keep event</button>
        <button type="button" className="primary danger-button" disabled={busy} onClick={() => void save(true)}>
          {event?.recurring && scope === 'series' ? 'Confirm delete series' : 'Confirm delete event'}
        </button>
      </div> : <div className="record-controls">
        {event && <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete event</button>}
        {event && transfers && canTransferToList && <button type="button" className="text-button"
          disabled={busy || drafts.series !== event.series || drafts.instance !== event.draft}
          onClick={() => { onCancel(); transfers.moveToList(event, copyToList); }}>{copyToList ? 'Copy to list' : 'Move to list'}</button>}
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : transfer ? fieldLoss ? 'Move' : 'Confirm move to Calendar' : 'Save event'}</button>
      </div>}
    </footer>
  </form>;
}

let knownZones: string[] | undefined;

function ZoneField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  // Over 400 zones: build the options once per value, not on every keystroke in the editor.
  const options = useMemo(() => {
    knownZones ??= Intl.supportedValuesOf('timeZone');
    return [...new Set([value, deviceTimeZone(), 'UTC', ...knownZones])]
      .map((zone) => <option key={zone} value={zone}>{zone === 'floating' ? 'Local time (floating)' : zone}</option>);
  }, [value]);
  return <label>Time zone<Select label="Time zone" value={value} onChange={onChange} searchable>{options}</Select></label>;
}

function RepeatField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const simple = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=(\d+))?$/u.exec(value);
  const frequency = simple?.[1] ?? (value ? 'custom' : '');
  const interval = simple?.[2] ?? '1';
  return <div className="calendar-fields">
    <label>Repeat<Select label="Repeat" value={frequency} onChange={(chosen) => {
      onChange(chosen ? `FREQ=${chosen}${Number(interval) > 1 ? `;INTERVAL=${interval}` : ''}` : '');
    }}>
      <option value="">Does not repeat</option>
      {Object.entries(frequencies).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      {frequency === 'custom' && <option value="custom">Existing recurrence rule</option>}
    </Select></label>
    {simple && <label>Repeat every<input type="number" min="1" step="1" required value={interval} onChange={(e) => {
      const value = e.currentTarget.valueAsNumber;
      if (Number.isSafeInteger(value) && value > 0) onChange(`FREQ=${frequency}${value > 1 ? `;INTERVAL=${value}` : ''}`);
    }} /></label>}
  </div>;
}

type EventField = 'title' | 'calendar' | 'date' | 'start' | 'endDate' | 'end';

// Maps a validation message from the event model to the field it is about.
function eventProblemField(message: string, allDay: boolean): EventField | undefined {
  if (message === 'Enter an event title.') return 'title';
  if (message === 'Choose a calendar.') return 'calendar';
  if (message === 'Choose valid start and end dates.' || message === 'Choose a valid event date.') return 'date';
  if (message === 'Choose a start and end time.' || message === 'Choose a valid event time.' ||
    message.startsWith('That local time does not exist')) return allDay ? 'date' : 'start';
  if (message === 'The end must be after the start.') return allDay ? 'endDate' : 'end';
  return undefined;
}
