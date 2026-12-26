// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { enableReminders, openBatterySettings, reminderStatus } from '../../platform/reminders.ts';
import type { ReminderStatus } from '../../platform/reminders.ts';
import { askedBattery, askedCalendar, onReminderPrompt, rememberBattery, rememberCalendar } from './reminderPrompt.ts';
import type { PromptKind } from './reminderPrompt.ts';

const ready = (kind: PromptKind, status: ReminderStatus) => status.preciseAllowed &&
  (kind === 'item' ? status.itemsAllowed : status.calendarEnabled && status.calendarAllowed);

/** Android permissions, asked when the first reminder needs them. `wait` lasts while Android shows its own page. */
export function ReminderPrompts() {
  const [step, setStep] = useState<{ kind: PromptKind; show: 'ask' | 'wait' | 'battery' }>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const waiting = step?.show === 'wait' ? step.kind : undefined;

  function settle(kind: PromptKind, status: ReminderStatus) {
    const battery = status.batteryLimited && !askedBattery();
    if (battery) rememberBattery();
    setStep(battery ? { kind, show: 'battery' } : undefined);
  }

  useEffect(() => onReminderPrompt((kind) => {
    void reminderStatus().then((status) => {
      if (ready(kind, status)) settle(kind, status);
      else if (kind === 'item' || !askedCalendar() && !status.calendarEnabled) {
        if (kind === 'calendar') rememberCalendar();
        setProblem('');
        setStep({ kind, show: 'ask' });
      }
    }).catch(() => undefined);
  }), []);

  useEffect(() => {
    if (!waiting) return;
    const check = () => {
      if (document.hidden) return;
      void reminderStatus().then((status) => { if (ready(waiting, status)) settle(waiting, status); }).catch(() => undefined);
    };
    window.addEventListener('focus', check);
    window.addEventListener('plaindo:resumed', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener('plaindo:resumed', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [waiting]);

  if (!step || step.show === 'wait') return null;
  const close = () => setStep(undefined);
  if (step.show === 'battery') return <CompactDialog key="battery" title="Keep reminders on time" onCancel={close}>
    <p>To save battery, your phone may delay PlainDo’s reminders. In the battery settings, choose <strong>No restrictions</strong> or <strong>Unrestricted</strong>.</p>
    <div className="record-controls reminder-prompt">
      <button type="button" className="text-button" data-android-back onClick={close}>Not now</button>
      <button type="button" className="primary" onClick={() => { close(); void openBatterySettings().catch(() => undefined); }}>Battery settings</button>
    </div>
  </CompactDialog>;
  return <CompactDialog key="ask" title={step.kind === 'calendar' ? 'Turn on calendar reminders?' : 'Turn on reminders?'} busy={busy} onCancel={close}>
    <p>Android will ask you to allow notifications and alarms, so PlainDo can remind you on time.</p>
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="record-controls reminder-prompt">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={close}>Not now</button>
      <button type="button" className="primary" disabled={busy} onClick={() => {
        setBusy(true);
        void enableReminders(true, step.kind).then((status) => {
          if (ready(step.kind, status)) settle(step.kind, status);
          else setStep({ kind: step.kind, show: 'wait' });
        }).catch(() => setProblem('Could not update reminders. Try again.')).finally(() => setBusy(false));
      }}>Turn on</button>
    </div>
  </CompactDialog>;
}
