// SPDX-License-Identifier: MIT
import { createContext, useContext, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { canRemind, reminderFor, reminderTime, setTaskReminder, useTaskReminders } from '../../application/taskReminders.ts';
import type { TaskReminder } from '../../application/taskReminders.ts';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { SettingsRow } from '../../design/SettingsRow.tsx';
import { hasReminders, isDesktop } from '../../platform/windows.ts';
import { formatTime, useTimeFormat } from '../../design/timeFormat.ts';
import { TimeInput } from '../../design/TimeInput.tsx';
import { pickAndroidTime, supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { useNow } from '../calendar/useNow.ts';
import { askForReminders } from './reminderPrompt.ts';
import './reminders.css';

type TaskReminderState = { upcoming: readonly TaskReminder[]; open: (row: LocatedRecord) => void };
const TaskReminderContext = createContext<TaskReminderState | null>(null);

const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
function dayName(date: string) {
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  return date === localDate(today) ? 'Today' : date === localDate(tomorrow) ? 'Tomorrow'
    : shortDate.format(new Date(`${date}T00:00:00Z`));
}

/** The reminder of a row: its text while the time is still ahead, and the way to change it. */
export function useTaskReminder(row: LocatedRecord) {
  const state = useContext(TaskReminderContext);
  const format = useTimeFormat();
  const reminder = state && reminderFor(state.upcoming, row);
  return { label: reminder ? `${dayName(reminder.at.slice(0, 10))} ${formatTime(reminder.at.slice(11), format)}` : undefined,
    open: state?.open };
}

export function TaskReminderRow({ row }: { row: LocatedRecord }) {
  const { label, open } = useTaskReminder(row);
  if (!open || !canRemind(row)) return null;
  return <button type="button" className="list-link settings-row-trigger" aria-haspopup="dialog" onClick={() => open(row)}>
    <SettingsRow label="Remind me" value={label ?? 'Off'} />
  </button>;
}

export function TaskRemindersProvider({ collection, children }: { collection: string; children: ReactNode }) {
  const reminders = useTaskReminders();
  const now = useNow();
  const [row, setRow] = useState<LocatedRecord>();
  if (!hasReminders) return children;
  const upcoming = reminders.filter((reminder) => reminder.collection === collection && reminderTime(reminder) > now.getTime());
  return <TaskReminderContext.Provider value={{ upcoming, open: setRow }}>
    {children}
    {row && <RemindMeDialog collection={collection} row={row} current={reminderFor(upcoming, row)} close={() => setRow(undefined)} />}
  </TaskReminderContext.Provider>;
}

/** The next full hour that is at least half an hour away. */
function suggestedTime() {
  const time = new Date(Date.now() + 90 * 60_000);
  return `${localDate(time)}T${String(time.getHours()).padStart(2, '0')}:00`;
}

function RemindMeDialog({ collection, row, current, close }: {
  collection: string; row: LocatedRecord; current?: TaskReminder; close: () => void;
}) {
  const [start] = useState(() => current?.at ?? suggestedTime());
  const [date, setDate] = useState(start.slice(0, 10));
  const [time, setTime] = useState(start.slice(11));
  const [problem, setProblem] = useState('');
  const android = supportsAndroidCalendar();
  const now = useNow();
  const at = `${date}T${time}`;
  const past = !isDesktop && !!time && reminderTime({ at }) <= now.getTime();

  function save(at?: string) {
    try { setTaskReminder(collection, row, at); }
    catch { setProblem('The reminder could not be saved. Try again.'); return; }
    close();
    if (at) askForReminders('item');
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!(reminderTime({ at }) > Date.now())) { setProblem('Choose a time that has not passed.'); return; }
    save(at);
  }

  return <CompactDialog title="Remind me" onCancel={close}>
    <form className="editor remind-me" onSubmit={submit}>
      <p>{androidMailTitle(row.record.description)}</p>
      <div className="calendar-fields">
        <label>Date<span className={android ? 'date-choice' : undefined}>
          {android && <span className="select-trigger" aria-hidden><span>{dayName(date)}</span><ChevronDown size={16} /></span>}
          <input type="date" value={date} min={localDate()} required onChange={(event) => {
            setProblem('');
            if (event.currentTarget.value) setDate(event.currentTarget.value);
          }} />
        </span></label>
        {android ? <label>Time<button type="button" className="select-trigger" aria-haspopup="dialog" aria-label={`Time: ${formatTime(time)}`}
          onClick={() => {
            setProblem('');
            void pickAndroidTime('Time', time).then((next) => { if (next !== undefined) setTime(next); })
              .catch(() => setProblem('Could not open the time picker.'));
          }}><span>{formatTime(time)}</span><ChevronDown aria-hidden size={16} /></button></label>
          : <TimeInput label="Time" value={time} onChange={(next) => { setProblem(''); setTime(next); }} />}
      </div>
      {past && date === localDate(now) ? <>
        <p className="error" role="alert">{formatTime(time)} has passed. Choose a later time.</p>
        <button type="button" className="text-button" onClick={() => {
          setProblem('');
          setDate(localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)));
        }}>Use tomorrow at the same time</button>
      </> : problem && <p className="error" role="alert">{problem}</p>}
      <div className="record-controls">
        {current && <button type="button" className="text-button remove-reminder" onClick={() => save()}>Remove</button>}
        <button type="button" className="text-button" data-android-back onClick={close}>Cancel</button>
        <button type="submit" className="primary" disabled={past || !time || !date}>Save</button>
      </div>
    </form>
  </CompactDialog>;
}
