// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useState } from 'react';
import { enablePreciseCalendarReminders, enableReminders, openExactAlarmSettings, openReminderSettings, reminderStatus } from '../../platform/reminders.ts';
import type { ReminderStatus } from '../../platform/reminders.ts';

export function ReminderSettings({ syncProblem }: { syncProblem: string }) {
  const [status, setStatus] = useState<ReminderStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const failure = 'Reminder settings could not be opened. Try again.';
  const taskBlocked = !!status?.enabled && !status.allowed;
  const calendarBlocked = !!status?.calendarEnabled && !status.calendarAllowed;
  const preciseBlocked = !!status?.preciseCalendarEnabled && !status.preciseCalendarAllowed;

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

  async function setEnabled(enabled: boolean, kind: 'task' | 'calendar' | 'precise') {
    setBusy(true);
    setError('');
    try { setStatus(await (kind === 'precise' ? enablePreciseCalendarReminders(enabled) : enableReminders(enabled, kind))); }
    catch { setError('Could not update reminders. Try again.'); }
    finally { setBusy(false); }
  }

  return <section className="settings-section" aria-labelledby="reminder-settings-heading">
    <h2 id="reminder-settings-heading">Notifications</h2>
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
      <input type="checkbox" checked={status?.enabled ?? false} disabled={!status || busy}
        aria-describedby={taskBlocked ? 'reminder-blocked reminder-description' : 'reminder-description'}
        onChange={(event) => void setEnabled(event.currentTarget.checked, 'task')} />
      Task notifications
      {taskBlocked && <small className="reminder-requested" aria-hidden>Requested</small>}
    </label>
    <p id="reminder-description">Get a reminder for actions and waiting items due today, and when a tickler moves to Inbox.</p>
    <label className="settings-toggle">
      <input type="checkbox" checked={status?.calendarEnabled ?? false} disabled={!status || busy}
        aria-describedby={calendarBlocked ? 'reminder-blocked calendar-reminder-description' : 'calendar-reminder-description'}
        onChange={(event) => void setEnabled(event.currentTarget.checked, 'calendar')} />
      Calendar notifications
      {calendarBlocked && <small className="reminder-requested" aria-hidden>Requested</small>}
    </label>
    <p id="calendar-reminder-description">Get reminders set on events in visible calendars.</p>
    {status?.calendarEnabled && <>
      <label className="settings-toggle">
        <input type="checkbox" checked={!!status.preciseCalendarEnabled} disabled={busy}
          aria-describedby="precise-reminder-description"
          onChange={(event) => void setEnabled(event.currentTarget.checked, 'precise')} />
        Precise calendar reminders
      </label>
      <p id="precise-reminder-description">Use the scheduled time for CalDAV reminders.{preciseBlocked && ' Android access is needed for precise delivery.'}</p>
      {preciseBlocked && <button type="button" className="text-button" onClick={() => void openExactAlarmSettings().catch(() => setError(failure))}>
        Open Alarms &amp; reminders
      </button>}
    </>}
    {(error || syncProblem) && <p className="error" role="alert">{error || syncProblem}</p>}
    {!status && error && <button type="button" className="text-button" onClick={() => {
      setError('');
      void reminderStatus().then(setStatus).catch(() => setError(failure));
    }}>Retry</button>}
  </section>;
}
