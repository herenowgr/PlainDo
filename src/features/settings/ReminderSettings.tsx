// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { defaultReminders, saveDefaultReminder, saveAndPublishSnoozeTime, snoozeTimes, useDefaultReminder, useSnoozeTime } from '../../application/reminderSettings.ts';
import { reminderTime, useTaskReminders } from '../../application/taskReminders.ts';
import { Select } from '../../design/Select.tsx';
import { enableReminders, openExactAlarmSettings, openReminderSettings, publishSnoozeTime, reminderStatus } from '../../platform/reminders.ts';
import type { ReminderStatus } from '../../platform/reminders.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import '../reminders/reminders.css';

export function ReminderSettings({ syncProblem }: { syncProblem: string }) {
  const [status, setStatus] = useState<ReminderStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const failure = 'Reminder settings could not be opened. Try again.';
  const defaultReminder = useDefaultReminder();
  const snoozeTime = useSnoozeTime();
  const [now] = useState(Date.now);
  const hasTaskReminders = useTaskReminders().some((reminder) => reminderTime(reminder) > now);
  const taskBlocked = !!status && (status.enabled && !status.allowed || hasTaskReminders && !status.itemsAllowed);
  const calendarBlocked = !!status?.calendarEnabled && !status.calendarAllowed;
  const calendarImprecise = !!status?.calendarEnabled && status.calendarAllowed && !status.preciseAllowed;
  const preciseBlocked = calendarImprecise || hasTaskReminders && !!status?.itemsAllowed && !status.preciseAllowed;

  useEffect(() => {
    let active = true;
    const read = () => {
      if (document.hidden) return;
      void reminderStatus().then((next) => {
        if (active) { setStatus(next); setError(''); }
      }).catch(() => { if (active) setError(failure); });
    };
    read();
    window.addEventListener('focus', read);
    window.addEventListener('plaindo:resumed', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      active = false;
      window.removeEventListener('focus', read);
      window.removeEventListener('plaindo:resumed', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, []);

  async function setEnabled(enabled: boolean, kind: 'task' | 'calendar') {
    setBusy(true);
    setError('');
    try { setStatus(await enableReminders(enabled, kind)); }
    catch { setError('Could not update reminders. Try again.'); }
    finally { setBusy(false); }
  }

  function choose(save: () => void) {
    setError('');
    try { save(); }
    catch { setError('Could not save your choice. Try again.'); }
  }

  return <SettingsGroup title="Notifications" id="reminder-settings-heading">
    {(taskBlocked || calendarBlocked) && <div className="reminder-blocked">
      <p role="status" id="reminder-blocked">
        {taskBlocked && calendarBlocked ? 'Task and calendar notifications are off in Android.'
          : taskBlocked ? 'Task notifications are off in Android.' : 'Calendar notifications are off in Android.'}
      </p>
      <button type="button" className="text-button" onClick={() => void openReminderSettings().catch(() => setError(failure))}>
        Open Android notification settings
      </button>
    </div>}
    <label className="settings-toggle">
      <input type="checkbox" role="switch" checked={status?.enabled ?? false} disabled={!status || busy}
        aria-describedby={taskBlocked ? 'reminder-blocked reminder-description' : 'reminder-description'}
        onChange={(event) => void setEnabled(event.currentTarget.checked, 'task')} />
      Task notifications
      {status?.enabled && !status.allowed && <small className="reminder-requested" aria-hidden>Requested</small>}
    </label>
    <p id="reminder-description">Get a reminder for actions and waiting items due today, and when a tickler moves to Inbox.</p>
    <label className="settings-toggle">
      <input type="checkbox" role="switch" checked={status?.calendarEnabled ?? false} disabled={!status || busy}
        aria-describedby={calendarBlocked ? 'reminder-blocked calendar-reminder-description'
          : calendarImprecise ? 'calendar-reminder-description exact-reminder-blocked' : 'calendar-reminder-description'}
        onChange={(event) => void setEnabled(event.currentTarget.checked, 'calendar')} />
      Calendar reminders
      {(calendarBlocked || calendarImprecise) && <small className="reminder-requested" aria-hidden>Requested</small>}
    </label>
    <p id="calendar-reminder-description">Get CalDAV reminders at their scheduled time.</p>
    {preciseBlocked && <div className="reminder-blocked">
      <p id="exact-reminder-blocked" role="status">Reminders may be delayed. Allow Alarms &amp; reminders in Android.</p>
      <button type="button" className="text-button" onClick={() => void openExactAlarmSettings().catch(() => setError(failure))}>
        Open Alarms &amp; reminders
      </button>
    </div>}
    <label className="query-search reminder-choice">Default reminder
      <Select label="Default reminder" value={defaultReminder} onChange={(value) => choose(() => saveDefaultReminder(value))}>
        {Object.entries(defaultReminders).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </Select>
    </label>
    <p>For new events with a time. You can change it in each event.</p>
    <label className="query-search reminder-choice">Snooze time
      <Select label="Snooze time" value={snoozeTime} onChange={(value) => choose(() => {
        void saveAndPublishSnoozeTime(value, publishSnoozeTime).catch(() => setError('Could not update reminders. Try again.'));
      })}>
        {Object.entries(snoozeTimes).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </Select>
    </label>
    {(error || syncProblem) && <p className="error" role="alert">{error || syncProblem}</p>}
    {!status && error && <button type="button" className="text-button" onClick={() => {
      setError('');
      void reminderStatus().then(setStatus).catch(() => setError(failure));
    }}>Retry</button>}
  </SettingsGroup>;
}
