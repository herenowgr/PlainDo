// SPDX-License-Identifier: MIT
import { useEffect } from 'react';
import { dueReminderCounts } from '../../application/reminders.ts';
import { checkTaskReminders, reminderTime, retryTaskReminderSave, useTaskReminders } from '../../application/taskReminders.ts';
import { transferKey } from '../../application/recordDeletion.ts';
import { formatTime, useTimeFormat } from '../../design/timeFormat.ts';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { publishReminders, publishSnoozeTime, publishTaskReminders } from '../../platform/reminders.ts';
import { androidMailReference, androidMailTitle } from '../../platform/androidApp.ts';
import type { PreviewState } from '../../repository/previewCollection.ts';
import { isDesktop } from '../../platform/windows.ts';
import { syncWindowsReminderPreferences } from '../desktop/windowsReminderPreferences.ts';
import type { Dispatch, SetStateAction } from 'react';

export function useCollectionReminders({
  publishesReminders, records, reminderCollection, transferRows, resume, taskReminders, state, today,
  windowsReminderCollection, setError, setTaskReminderError, setReminderSaveFailed, setReminderError, setToday, setResume,
}: {
  publishesReminders: boolean;
  records: readonly LocatedRecord[];
  reminderCollection: string;
  transferRows: Set<string>;
  resume: number;
  taskReminders: ReturnType<typeof useTaskReminders>;
  state: PreviewState;
  today: string;
  windowsReminderCollection?: string;
  setError: (message: string) => void;
  setTaskReminderError: (message: string) => void;
  setReminderSaveFailed: (failed: boolean) => void;
  setReminderError: (message: string) => void;
  setToday: (today: string) => void;
  setResume: Dispatch<SetStateAction<number>>;
}) {
  useEffect(() => {
    if (!publishesReminders) return;
    void (isDesktop ? syncWindowsReminderPreferences() : publishSnoozeTime()).catch(() => undefined);
  }, [publishesReminders]);

  useEffect(() => {
    try {
      // Lists that are not here yet say nothing about the tasks.
      const lost = records.length ? checkTaskReminders(reminderCollection, records, (row) => transferRows.has(transferKey(row))) : [];
      if (lost.length) setError(lost.length === 1 ? `PlainDo could not find “${androidMailTitle(lost[0])}” any more, so its reminder was removed.`
        : `PlainDo could not find ${lost.length} tasks any more, so their reminders were removed.`);
      retryTaskReminderSave();
      setReminderSaveFailed(false);
    } catch { setReminderSaveFailed(true); }
  }, [records, reminderCollection, transferRows, resume, taskReminders]);

  const reminderFormat = useTimeFormat();
  useEffect(() => {
    if (!publishesReminders) return;
    let active = true;
    const tasks = taskReminders.filter(({ collection }) => collection === reminderCollection)
      .map((reminder) => {
        const mail = androidMailReference(reminder.title);
        const time = formatTime(reminder.at.slice(11, 16), reminderFormat);
        return { key: reminder.key, at: reminderTime(reminder), title: mail?.title ?? reminder.title,
          displayTime: mail ? `${time} · Email · ${mail.client}` : time, localStart: `${reminder.at}:00`, minutesBefore: 0 };
      })
      .sort((a, b) => a.at - b.at);
    void publishTaskReminders(tasks).then(() => { if (active) setTaskReminderError(''); })
      .catch(() => { if (active) setTaskReminderError('Reminders could not be refreshed. Reopen PlainDo to retry.'); });
    return () => { active = false; };
  }, [publishesReminders, reminderCollection, reminderFormat, resume, taskReminders]);

  useEffect(() => {
    if (!publishesReminders || document.hidden) return;
    let active = true;
    const alert = state.undo?.ticklerAlert;
    // state.undo changes only after the journal commit, so this is the saved activation and its lines.
    const activation = alert?.day === today && state.undo?.activated?.length
      ? { ...alert, count: state.undo.activated.length, lines: state.undo.activated } : undefined;
    void publishReminders(dueReminderCounts(records, today), activation, windowsReminderCollection).then(() => {
      if (active) setReminderError('');
    }).catch(() => { if (active) setReminderError('Reminders could not be refreshed. Reopen PlainDo to retry.'); });
    return () => { active = false; };
  }, [records, publishesReminders, resume, state.undo, today, windowsReminderCollection]);

  useEffect(() => {
    const update = () => setToday(localDate());
    const recheck = () => {
      if (document.visibilityState === 'hidden') return;
      update();
      setResume((value) => value + 1);
    };
    const timer = window.setInterval(update, 15_000);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, []);
}
