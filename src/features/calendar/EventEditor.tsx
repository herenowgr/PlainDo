// SPDX-License-Identifier: MIT
import { androidMailReference, androidMailTitle } from '../../platform/androidApp.ts';
import { hasReminders, isDesktop } from '../../platform/windows.ts';
import { canEditRestrictedAndroidText, hasAndroidProviderReminders, isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import type { AndroidEventTextChanges } from '../../calendar/androidEvents.ts';
import { ChevronDown, Copy } from 'lucide-react';
import { Fragment, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Select } from '../../design/Select.tsx';
import { TimeInput } from '../../design/TimeInput.tsx';
import { EditorDelete } from '../../design/EditorDelete.tsx';
import { FieldLossConfirmation } from '../../design/FieldLossConfirmation.tsx';
import { useUnsavedChanges } from '../../design/UnsavedChanges.tsx';
import { leaveForm } from '../../application/unsavedChanges.ts';
import { formatTime } from '../../design/timeFormat.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { deviceTimeZone, editCalendarEvent, emptyEventDraft, newCalendarEvent, offsetDays } from '../../calendar/events.ts';
import { canMoveEventToList } from '../../application/calendarTransfers.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import { isPlainDoDay } from '../../calendar/days.ts';
import { calendarAccountLabel, calendarDisplayColor, canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount, CalendarCollection } from '../../calendar/calendars.ts';
import type { CalendarSync } from './useCalendarSync.ts';
import { useCalendarTransfers } from './CalendarTransferContext.tsx';
import { useCalendar } from './CalendarContext.tsx';
import { pickAndroidTime, supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { canMoveCalendarEvent, fitsAndroidCalendar } from '../../sync/caldav/moves.ts';
import { ReminderFields } from './ReminderFields.tsx';
import '../reminders/reminders.css';
import { readDefaultReminder } from '../../application/reminderSettings.ts';
import { askForReminders } from '../reminders/reminderPrompt.ts';
import { RepeatField } from './RepeatField.tsx';
import { isStrongEtag } from '@plaindo/dav-core/etag';

type Scope = 'series' | 'instance';
type SaveEventText = (event: CalendarOccurrence, changes: AndroidEventTextChanges) => Promise<void>;
const eventDateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

/** Use the original reference even while the subject is temporarily empty. */
function eventTitleField(original: string, value: string) {
  const mail = androidMailReference(original);
  const suffix = mail ? original.slice(mail.title.length) : '';
  return { mail, suffix, text: suffix ? value.slice(0, -suffix.length) : value };
}

export function eventEditRestriction(event: CalendarOccurrence, calendar?: CalendarCollection) {
  if (!calendar) return 'This calendar is unavailable.';
  if (isPlainDoDay(event)) return 'PlainDo shows this day. Change it in Settings → Calendar.';
  if (!canWriteCalendar(calendar)) return 'This calendar is read-only.';
  if (event.source.transferring) return 'A transfer is in progress.';
  if (event.source.conflicted) return 'Resolve the sync conflict before editing.';
  if (event.writable) return;
  if (event.editRestriction === 'version') return 'PlainDo needs a current server version before it can edit this event.';
  if (event.editRestriction === 'zone') return 'PlainDo does not recognize the time zone of this event, so it shows the time as written and cannot edit it.';
  if (event.editRestriction === 'schedule') return 'This event has scheduling information that PlainDo cannot edit.';
  return 'PlainDo cannot edit this event format.';
}

function anHourFrom(date: string, start: string) {
  const hour = Number(start.slice(0, 2)) + 1;
  return { start, end: `${String(hour % 24).padStart(2, '0')}:00`, endDate: hour < 24 ? date : offsetDays(date, 1) };
}

export function EventEditor({ account, event, date, time, onCancel, onSave, saveEvent, saveEventText, prepareDelete, deleteEvent, backLabel = 'Back to calendar', heading, initialDraft, transfer, versionCheck, fieldLoss, transferProjects, mobileTransfer = false, onCopy, copying = false }: {
  account: CalendarAccount; event?: CalendarOccurrence; date: string; /** A new event starts at this full hour. */ time?: string; onCancel: () => void;
  onSave: () => void; saveEvent: CalendarSync['save'];
  prepareDelete?: CalendarSync['prepareDelete'];
  deleteEvent?: CalendarSync['deleteEvent'];
  heading?: string;
  saveEventText?: SaveEventText;
  backLabel?: string;
  initialDraft?: EventDraft;
  onCopy?: () => void;
  copying?: boolean;
  transfer?: (id: string, draft: EventDraft, selectedProject: string) => Promise<void>;
  fieldLoss?: readonly string[];
  transferProjects?: { needsChoice: boolean; choices: readonly { tag: string; title?: string; problem?: string }[] };
  mobileTransfer?: boolean;
  versionCheck?: { busy: boolean; error?: string; copyOnly: boolean; retry: () => void };
}) {
  const transfers = useCalendarTransfers();
  const [id] = useState(() => crypto.randomUUID());
  const [scope, setScope] = useState<Scope>(event?.recurrence ? 'instance' : 'series');
  const [drafts, setDrafts] = useState(() => {
    const draft = initialDraft ?? { ...emptyEventDraft(date, account.defaultCalendar ?? ''), ...time && anHourFrom(date, time) };
    return { series: event?.series ?? draft, instance: event?.draft ?? draft };
  });
  // Until someone chooses a reminder, a new event with a time follows the default of Settings.
  const [defaultReminder] = useState(readDefaultReminder);
  const [reminderChosen, setReminderChosen] = useState(!!event || !!initialDraft);
  const [problem, setProblem] = useState('');
  const [selectedProject, setSelectedProject] = useState('');
  const shownProjects = transferProjects?.choices.filter(({ tag }) => !transferProjects.needsChoice || tag === selectedProject) ?? [];
  const projectNames = shownProjects.flatMap(({ title }) => title ?? []);
  const projectProblem = shownProjects.find(({ problem }) => problem)?.problem;
  const keptFields = new Set(shownProjects.filter(({ title }) => title).map(({ tag }) => `Project · +${tag}`));
  const losses = fieldLoss?.filter((field) => !keptFields.has(field) &&
    !(transferProjects?.needsChoice && transferProjects.choices.some(({ tag }) => tag !== selectedProject && field === `Project · +${tag}`))) ?? [];
  // DS-FORM-02: a problem that belongs to one field is shown under it and the field gets focus.
  const [problemField, setProblemField] = useState<EventField>();
  const formId = useId();
  const fieldId = (field: EventField) => `${formId}-${field}`;
  const fieldProps = (field: EventField) => problemField === field
    ? { id: fieldId(field), 'aria-invalid': true as const, 'aria-describedby': `${fieldId(field)}-error` }
    : { id: fieldId(field) };
  const fieldMessage = (field: EventField) => problem && problemField === field
    ? <p className="error field-error" id={`${fieldId(field)}-error`} role="alert">{problem}</p> : null;
  const [busy, setBusy] = useState(false);
  const choosingTime = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState<Awaited<ReturnType<CalendarSync['prepareDelete']>>>();
  const calendarState = useCalendar();
  const [saved] = useState(drafts);
  const [originalSource] = useState(event?.source);
  const changed = JSON.stringify(drafts) !== JSON.stringify(saved);
  useUnsavedChanges(changed);
  const cancel = () => leaveForm(onCancel);
  const presetReminder = ({ calendar, allDay }: Pick<EventDraft, 'calendar' | 'allDay'>) =>
    allDay || account.calendars.find(({ url }) => url === calendar)?.maxReminders === 0 ? '' : defaultReminder;
  const draft = reminderChosen ? drafts[scope] : { ...drafts[scope], alarm: presetReminder(drafts[scope]) };
  const titleField = eventTitleField(saved[scope].title, draft.title);
  // A new event shows its reminder with the time. Everything else stays in More details.
  const reminderFirst = !event && !draft.allDay;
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
  const destination = account.calendars.find(({ url }) => url === draft.calendar);
  const allowEmail = isAndroidCalendarAddress(draft.calendar) && !!destination?.supportsEmailReminders;
  const restriction = event && eventEditRestriction(event, calendar);
  const editing = !restriction && !versionCheck;
  const canTransferToList = !!event && !!transfers && !event.source.transferring && !isPlainDoDay(event);
  const validMoveSource = !!event && !event.source.pending && !event.source.conflicted;
  const moveToList = validMoveSource && editing && !!calendar?.visible && canMoveEventToList(event);
  const copyToList = !!event && !!calendar && (
    !canWriteCalendar(calendar) || !!versionCheck?.copyOnly ||
    validMoveSource && !versionCheck && (
      !!event.editRestriction && event.editRestriction !== 'version' ||
      editing && isStrongEtag(event.source.etag) && calendar.visible && !moveToList
    )
  );
  const sameTransferSource = event && originalSource &&
    event.source.calendar === originalSource.calendar && event.source.url === originalSource.url &&
    event.source.etag === originalSource.etag && event.source.data === originalSource.data;
  const listAction = event && transfers && canTransferToList && <button type="button" className="text-button"
    data-calendar-list-transfer
    disabled={busy || (!moveToList && !copyToList) || changed || !sameTransferSource}
    onClick={() => { onCancel(); transfers.moveToList(event, copyToList); }}>
    {copyToList ? 'Copy to list' : 'Move to list'}
  </button>;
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
    return supportsAndroidCalendar() ? <label>{label}
      <button {...fieldProps(field)} type="button" className="select-trigger" aria-haspopup="dialog"
        aria-label={`${label}: ${formatTime(value)}`} disabled={busy} onClick={async () => {
          if (choosingTime.current) return;
          choosingTime.current = true;
          try {
            const time = await pickAndroidTime(label, value);
            if (time !== undefined && time !== value) change(time);
          } catch { fail('Could not open the time picker.'); }
          finally { choosingTime.current = false; }
        }}>
        <span>{formatTime(value)}</span><ChevronDown aria-hidden size={16} />
      </button></label> :
      <TimeInput {...fieldProps(field)} label={label} value={value} disabled={busy} onChange={change}
        duration={field === 'end' ? (end) => {
          const minutes = (Date.parse(`${draft.endDate}T${end}Z`) - Date.parse(`${draft.date}T${draft.start}Z`)) / 60_000;
          if (!Number.isFinite(minutes) || minutes < 0) return undefined;
          if (minutes < 60) return `${minutes} min`;
          const hours = Math.floor(minutes / 60);
          const rest = minutes % 60;
          return rest ? `${hours}h ${rest}m` : `${hours}h`;
        } : undefined} />;
  }

  async function save(removing = false) {
    if (busy || !editing) return;
    setBusy(true);
    setProblem('');
    setProblemField(undefined);
    try {
      if (transfer) {
        if (projectProblem || transferProjects?.needsChoice && !selectedProject) {
          throw new Error(projectProblem ?? 'Choose the project for this action before moving it.');
        }
        await transfer(id, draft, selectedProject);
      }
      else if (!removing && moving && event && calendarState) await calendarState.moves.move(event, draft);
      else if (event) {
        if (removing && deleteEvent && confirmDelete !== undefined) await deleteEvent(event, scope, confirmDelete);
        else await saveEvent({ source: event.source, data: editCalendarEvent(event, scope, removing ? null : draft) });
      }
      else await saveEvent({ calendar: draft.calendar, id, data: newCalendarEvent(draft, id) });
      onSave();
      if (hasReminders && !removing && draft.alarm && !isAndroidCalendarAddress(draft.calendar)) askForReminders('calendar');
    } catch (failure) {
      if (removing) setConfirmDelete(undefined);
      fail(failure instanceof Error ? failure.message : 'The event could not be saved.');
    }
    finally { setBusy(false); }
  }

  async function askToDelete() {
    if (busy || !event || !prepareDelete) return;
    setBusy(true);
    setProblem('');
    setProblemField(undefined);
    try { setConfirmDelete(await prepareDelete(event, scope)); }
    catch (failure) { fail(failure instanceof Error ? failure.message : 'The project links could not be checked.'); }
    finally { setBusy(false); }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (titleField.mail && !titleField.text.trim()) { fail('Enter an event title.'); return; }
    if (!event && !draft.calendar) { fail('Choose a calendar.'); return; }
    const originalAlarms = event && !moving ? (scope === 'series' ? event.series : event.draft).alarm.split(',') : [];
    if (!allowEmail && draft.alarm.split(',').some((alarm) => alarm.startsWith('email:') && !originalAlarms.includes(alarm))) {
      e.currentTarget.querySelector('details')?.setAttribute('open', '');
      fail('This calendar does not support new email reminders.');
      return;
    }
    void save();
  }

  if (event && !editing) {
    if (saveEventText && !transfer && !versionCheck && canEditRestrictedAndroidText(event, calendar)) {
      return <RestrictedEventTextEditor key={event.source.url} event={event} saveEventText={saveEventText}
        onCancel={onCancel} onSave={onSave} onCopy={canTransferToList ? () => { onCancel(); transfers!.moveToList(event, true); } : undefined} />;
    }
    const color = calendar && calendarDisplayColor(calendar);
    const date = eventDateLabel.format(new Date(`${event.date}T00:00:00Z`));
    const lastDate = event.lastDate !== event.date && eventDateLabel.format(new Date(`${event.lastDate}T00:00:00Z`));
    return <div className="calendar-readonly">
      <header className="editor-heading">
        <h2 id="event-editor-title">{androidMailTitle(event.title)}</h2>
        {listAction}
      </header>
      {calendar && <p className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{calendar.name}</p>}
      <p className="calendar-event-when">{date}{lastDate && ` – ${lastDate}`} · {event.allDay ? 'All day' : eventTimeLabel(event)}</p>
      {draft.location && <p>{draft.location}</p>}
      {draft.notes && <p className="calendar-notes">{draft.notes}</p>}
      {/^(https?):\/\//iu.test(draft.url) && <a href={draft.url} target="_blank" rel="noreferrer">{draft.url}</a>}
      <p className="calendar-event-restriction" role={versionCheck ? versionCheck.busy ? 'status' : 'alert' : undefined}>
        {versionCheck?.busy ? 'Checking the server version…' : versionCheck?.error ?? restriction}
      </p>
      <div className="record-controls calendar-preview-actions">
        {versionCheck && !versionCheck.busy &&
          <button type="button" className="text-button" onClick={versionCheck.retry}>Try again</button>}
        <button type="button" className="text-button" data-android-back onClick={onCancel}>{backLabel}</button>
      </div>
    </div>;
  }

  const projectSummary = !!projectNames.length && !transferProjects?.needsChoice && <p className="calendar-event-destination">
    {projectNames.length === 1 ? 'Project' : 'Projects'} · {projectNames.join(', ')}
  </p>;
  const lossConfirmation = losses.length > 0 && <FieldLossConfirmation fields={losses} focusOnMount={mobileTransfer}
    id={mobileTransfer ? undefined : 'desktop-calendar-field-loss'} />;

  const reminderFields = <><ReminderFields key={`${scope} ${reminderChosen || draft.alarm}`} value={draft.alarm} allowEmail={allowEmail}
    maxReminders={destination?.maxReminders} onChange={(alarm) => { setReminderChosen(true); update({ alarm }); }} />
    {!hasReminders && <p className="quiet-text">Reminders are saved with the event. PlainDo can’t show notifications on this device.</p>}
  </>;

  return <form className="calendar-event-editor" onSubmit={submit}
    onInvalid={(event) => (event.target as HTMLElement).closest('details')?.setAttribute('open', '')}>
    <header className="editor-heading">
      <h2 id="event-editor-title">{copying ? 'Copy event' : heading ?? (transfer ? 'Move to Calendar' : event ? 'Edit event' : 'New event')}</h2>
      {confirmDelete === undefined && listAction}
      {confirmDelete === undefined && onCopy && <button type="button" className="text-button" disabled={busy || changed} onClick={onCopy}>
        <Copy aria-hidden size={16} /> Copy
      </button>}
    </header>
    {!mobileTransfer && <>{projectSummary}{lossConfirmation}</>}
    <div className="editor calendar-editor-fields">
      {mobileTransfer && <>{projectSummary}{lossConfirmation}</>}
      {transferProjects?.needsChoice && <div>
        <span className="editor-picker-label">Project</span>
        <Select label="Project" value={selectedProject} onChange={setSelectedProject}>
          <option value="" disabled>Choose a project</option>
          {transferProjects.choices.map(({ tag, title }) => <option key={tag} value={tag}>{title ?? `+${tag}`}</option>)}
        </Select>
      </div>}
      {projectProblem && <p className="error">{projectProblem}</p>}
      {event?.recurrence && <fieldset className="calendar-selection">
        <legend>Apply changes to</legend>
        {(['instance', 'series'] as const).map((value) => <label key={value} className="calendar-choice">
          <input type="radio" name="event-scope" value={value} checked={scope === value} disabled={busy}
            onChange={() => { setScope(value); setProblem(''); setConfirmDelete(undefined); }} />
          {value === 'instance' ? 'This event' : 'Entire series'}
        </label>)}
      </fieldset>}
      <label>{titleField.mail ? 'Subject' : 'Title'}<input {...fieldProps('title')} value={titleField.text} required autoFocus={!losses.length}
        onChange={(e) => update({ title: e.currentTarget.value + titleField.suffix })} /></label>
      {titleField.mail && <small className="record-metadata">Email · {titleField.mail.client}</small>}
      {fieldMessage('title')}
      {calendar && (event && !canMove || writable.length === 1) ? <p className="calendar-event-destination">Calendar · {calendar.name}
        {calendar.sourceLabel && <small className="calendar-source-label">{calendar.sourceLabel}</small>}</p> : <div {...fieldProps('calendar')} tabIndex={-1}><label>Calendar<Select label="Calendar" value={draft.calendar} onChange={(calendar) => update({ calendar })}>
        {!draft.calendar && <option value="">Choose a calendar</option>}
        {groups.length > 1 ? groups.map(({ key, label, calendars }) => <optgroup key={key} label={label}>
          {calendars.map(({ url, name, sourceLabel }) => <option value={url} key={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
        </optgroup>) : writable.map(({ url, name, sourceLabel }) => <option value={url} key={url}>{name}{sourceLabel ? ` · ${sourceLabel}` : ''}</option>)}
      </Select></label>{fieldMessage('calendar')}</div>}
      <div className="calendar-day-options">
        <label className="confirmation"><input type="checkbox" checked={draft.allDay} onChange={(e) => update({ allDay: e.currentTarget.checked })} /> All day</label>
        {!isDesktop && !draft.allDay && draft.zone !== 'floating' && draft.zone !== deviceTimeZone() &&
          <span className="calendar-event-destination">Time zone · {draft.zone}</span>}
      </div>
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
      {reminderFirst && <div className="calendar-first-reminder">{reminderFields}</div>}
      <details className="record-editor-details">
        <summary>More details</summary>
        <div className="editor">
          {!draft.allDay && <ZoneField value={draft.zone} onChange={(zone) => update({ zone })} />}
          {providerReminders ? <p>Use your calendar app to change reminders or repeat this event.</p> : <>
            {scope === 'series' && !moving && !copying && <RepeatField value={draft.repeat} date={draft.date} zone={draft.zone}
              onChange={(repeat) => update({ repeat })} />}
            {!reminderFirst && reminderFields}
          </>}
          <label>Location<input value={draft.location} onChange={(e) => update({ location: e.currentTarget.value })} /></label>
          <label>Notes<textarea value={draft.notes} rows={3} onChange={(e) => update({ notes: e.currentTarget.value })} /></label>
          <label>URL<input type="url" value={draft.url} onChange={(e) => update({ url: e.currentTarget.value })} /></label>
        </div>
      </details>
      {!confirmDelete && event && prepareDelete && deleteEvent && <EditorDelete label="Delete event" disabled={busy} onClick={() => void askToDelete()} />}
    </div>
    <footer className="calendar-editor-footer">
      {problem && !problemField && <p className="error" role="alert">{problem}</p>}
      {!!confirmDelete?.projectCount && <p>Delete this {event?.recurring && scope === 'series' ? 'series' : 'event'} and remove it from {confirmDelete.projectCount} {confirmDelete.projectCount === 1 ? 'project' : 'projects'}?</p>}
      {confirmDelete !== undefined ? <div className="record-controls">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={() => setConfirmDelete(undefined)}>Cancel</button>
        <button type="button" className="primary danger-button" disabled={busy} onClick={() => void save(true)}>
          {event?.recurring && scope === 'series' ? 'Delete series' : 'Delete event'}
        </button>
      </div> : <div className="record-controls editor-actions">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={cancel}>Cancel</button>
        <button type="submit" className="primary" disabled={busy || !!projectProblem || transferProjects?.needsChoice && !selectedProject}>{busy ? 'Saving…' : transfer ? 'Move' : 'Save'}</button>
      </div>}
    </footer>
  </form>;
}

function RestrictedEventTextEditor({ event, saveEventText, onCancel, onSave, onCopy }: {
  event: CalendarOccurrence; saveEventText: SaveEventText; onCancel: () => void; onSave: () => void; onCopy?: () => void;
}) {
  const [original] = useState(event);
  const [title, setTitle] = useState(original.draft.title);
  const [location, setLocation] = useState(original.draft.location);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const titleField = useRef<HTMLInputElement>(null);
  const displayTitle = eventTitleField(original.draft.title, title);
  const stale = event.source.etag !== original.source.etag || event.source.data !== original.source.data;
  const titleChanged = title !== original.draft.title;
  const changed = titleChanged || location !== original.draft.location;
  useUnsavedChanges(changed);
  const date = eventDateLabel.format(new Date(`${event.date}T00:00:00Z`));
  const endDate = event.lastDate !== event.date && eventDateLabel.format(new Date(`${event.lastDate}T00:00:00Z`));

  async function submit(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (saving.current || stale || !changed) return;
    if (titleChanged && !displayTitle.text.trim()) {
      setProblem('Enter an event title.');
      titleField.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    setProblem('');
    try {
      await saveEventText(original, {
        ...(titleChanged && { title }),
        ...(location !== original.draft.location && { location }),
      });
      onSave();
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'The event could not be saved.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <form className="calendar-event-editor" onSubmit={(form) => void submit(form)}>
    <header className="editor-heading">
      <h2 id="event-editor-title">Edit event details</h2>
      {onCopy && <button type="button" className="text-button" disabled={busy || changed || stale} onClick={onCopy}>Copy to list</button>}
    </header>
    <div className="editor calendar-editor-fields">
      <p className="calendar-event-restriction">PlainDo does not recognize this event’s time zone. You can edit its title and location.</p>
      <p className="calendar-event-when">{date}{endDate && ` – ${endDate}`} · {event.allDay ? 'All day' : eventTimeLabel(event)}</p>
      <label>{displayTitle.mail ? 'Subject' : 'Title'}<input ref={titleField} value={displayTitle.text} required={titleChanged} autoFocus disabled={busy}
        onChange={(e) => setTitle(e.currentTarget.value + displayTitle.suffix)} /></label>
      {displayTitle.mail && <small className="record-metadata">Email · {displayTitle.mail.client}</small>}
      <label>Location<input value={location} disabled={busy} onChange={(e) => setLocation(e.currentTarget.value)} /></label>
      {original.draft.notes && <p className="calendar-notes">{original.draft.notes}</p>}
      {/^(https?):\/\//iu.test(original.draft.url) && <a href={original.draft.url} target="_blank" rel="noreferrer">{original.draft.url}</a>}
    </div>
    <footer className="calendar-editor-footer">
      {(stale || problem) && <p className="error" role="alert">{stale ? 'This event changed. Close it and open it again before saving.' : problem}</p>}
      <div className="record-controls editor-actions">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={() => leaveForm(onCancel)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy || stale || !changed}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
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

type EventField = 'title' | 'calendar' | 'date' | 'start' | 'endDate' | 'end';

// Maps a validation message from the event model to the field it is about.
function eventProblemField(message: string, allDay: boolean): EventField | undefined {
  if (message === 'Enter an event title.') return 'title';
  if (message === 'Choose a calendar.') return 'calendar';
  if (message === 'Choose valid start and end dates.' || message === 'Choose a valid event date.') return 'date';
  if (message === 'Choose a start and end time.' || message === 'Choose a valid event time.' ||
    message.startsWith('That local time does not exist')) return allDay ? 'date' : 'start';
  if (message === 'The end must not be before the start.') return allDay ? 'endDate' : 'end';
  return undefined;
}
