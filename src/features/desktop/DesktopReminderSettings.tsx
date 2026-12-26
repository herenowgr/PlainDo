// SPDX-License-Identifier: MIT
import { useEffect, useId, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { defaultReminders, saveDefaultReminder, saveSnoozeTime, snoozeTimes, useDefaultReminder, useSnoozeTime } from '../../application/reminderSettings.ts';
import { Select } from '../../design/Select.tsx';
import { formatTime, useTimeFormat } from '../../design/timeFormat.ts';
import { windowsReminderStatus } from '../../platform/reminders.ts';
import type { WindowsReminderStatus } from '../../platform/reminders.ts';
import { readWindowsReminderPreferences, saveWindowsReminderPreference, syncWindowsReminderPreferences } from './windowsReminderPreferences.ts';
import type { WindowsReminderKind, WindowsReminderPreferences } from './windowsReminderPreferences.ts';

const categories = [
  { kind: 'actions', label: 'Actions due today', timing: 'One count per collection at {time} or when you open PlainDo later that day.' },
  { kind: 'ticklers', label: 'Ticklers', timing: 'When a Tickler returns to Inbox and the change is saved.' },
  { kind: 'calendar', label: 'Calendar events', timing: 'At the configured reminder time. A missed reminder can be delivered before the event starts.' },
  { kind: 'tasks', label: 'Task reminders', timing: 'At the time you set with Remind me.' },
] as const;

const deliveryCopy = 'Reminders appear in Windows while PlainDo is open, including when minimized. They stop when you quit PlainDo. ' +
  'You can manage delivery in Windows notification settings.';

export function DesktopReminderSettings() {
  const morning = formatTime('09:00', useTimeFormat());
  const defaultReminder = useDefaultReminder();
  const snoozeTime = useSnoozeTime();
  const id = useId();
  const status = `${id}-availability`;
  const [preferences, setPreferences] = useState<WindowsReminderPreferences>(() => readWindowsReminderPreferences());
  const [delivery, setDelivery] = useState<WindowsReminderStatus>();
  const [problem, setProblem] = useState('');
  const native = isTauri();
  const availabilityKnown = !native || delivery !== undefined;

  useEffect(() => {
    if (!native) return;
    let active = true;
    void windowsReminderStatus().then((next) => { if (active) setDelivery(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [native]);

  function choose(save: () => void) {
    try { save(); setProblem(''); }
    catch { setProblem('Could not save your reminder preference. Try again.'); }
  }

  function change(kind: WindowsReminderKind, enabled: boolean) {
    let next: WindowsReminderPreferences | undefined;
    try {
      next = saveWindowsReminderPreference(localStorage, kind, enabled);
      setPreferences(next);
      setProblem('');
    } catch {
      setProblem('Could not save your reminder preference. Try again.');
    }
    if (!native || !next) return;
    void syncWindowsReminderPreferences(next).then(setDelivery).catch(() => {
      if (delivery?.supported) setProblem('Windows reminders could not be updated. Try again.');
    });
  }

  return <>
    {delivery?.supported ? <>
      {!delivery.allowed && <p id={status} role="status">
        Windows notifications are turned off for PlainDo. Turn them on in Windows notification settings to see reminders.
      </p>}
      <p id={delivery.allowed ? status : undefined}>{deliveryCopy}</p>
    </> : availabilityKnown && <>
      <p id={status} role="status">Windows notifications are unavailable in this portable build. You can save your reminder choices.</p>
      <p>In supported builds, reminders can appear while PlainDo is open or minimized. They stop when you quit PlainDo.</p>
    </>}
    <div role="group" aria-label="Windows reminder preferences" aria-describedby={availabilityKnown ? status : undefined}>
      {categories.map(({ kind, label, timing }) => {
        const control = `${id}-${kind}`;
        const description = `${control}-timing`;
        return <div key={kind} className="desktop-preference-row">
          <div>
            <h3><label htmlFor={control}>{label}</label></h3>
            <p id={description}>{timing.replace('{time}', morning)}</p>
          </div>
          <input id={control} type="checkbox" checked={preferences[kind]} aria-describedby={availabilityKnown ? `${description} ${status}` : description}
            onChange={(event) => change(kind, event.currentTarget.checked)} />
        </div>;
      })}
      <div className="desktop-preference-row">
        <div><h3>Default reminder</h3><p>For new events with a time. You can change it in each event.</p></div>
        <Select label="Default reminder" value={defaultReminder} onChange={(value) => choose(() => saveDefaultReminder(value))}>
          {Object.entries(defaultReminders).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </Select>
      </div>
      <div className="desktop-preference-row">
        <div><h3>Snooze time</h3><p>How long Snooze waits.</p></div>
        <Select label="Snooze time" value={snoozeTime} onChange={(value) => choose(() => {
          saveSnoozeTime(value);
          if (native) void syncWindowsReminderPreferences(preferences).then(setDelivery).catch(() => undefined);
        })}>
          {Object.entries(snoozeTimes).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </Select>
      </div>
    </div>
    {problem && <p className="error" role="alert">{problem}</p>}
  </>;
}
