// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { sortOptions } from '@plaindo/gtdtxt-core/rules/views';
import { readAppearance, setAppearance } from '../../design/appearance.ts';
import type { Appearance } from '../../design/appearance.ts';
import { readWeekStart, saveWeekStart, weekStarts } from '../../calendar/weekStart.ts';
import type { WeekStart } from '../../calendar/weekStart.ts';
import { defaultReminders, readDefaultReminder, readSnoozeTime, saveDefaultReminder, saveAndPublishSnoozeTime, snoozeTimes } from '../../application/reminderSettings.ts';
import { readTimeFormat, saveTimeFormat } from '../../platform/timeFormatPreference.ts';
import { automaticUpdateLabel, readAutomaticUpdateCheck, saveAutomaticUpdateCheck } from '../../platform/appUpdate.ts';
import { holidayCountries, readHolidayCountry, saveHolidayCountry } from '../../platform/calendarDays.ts';
import { readVoiceRecordingSetting, saveVoiceRecordingSetting } from '../../platform/voiceRecorder.ts';
import { desktopAdapter, hasReminders, isDesktop } from '../../platform/windows.ts';
import { readCaptureShortcut, setCaptureShortcut } from '../desktop/captureShortcut.ts';
import { publishSnoozeTime, readWindowsReminderPreferences, saveDeviceWindowsReminderPreference, syncWindowsReminderPreferences } from '../../platform/reminders.ts';
import type { WindowsReminderKind } from '../../platform/reminders.ts';
import { listNames } from '../../application/recordEditor.ts';
import { readListSort, saveListSort, sortedListKeys } from '../inbox/listSort.ts';
import { archiveOnCompletion, saveArchiveOnCompletion } from './completion.ts';
import { readStartupScreen, saveStartupScreen } from './startupScreen.ts';
import type { StartupScreen } from './startupScreen.ts';

/** One choice that this device can export and import. Every value is text, with `show` as its name in Settings. */
export type DeviceSetting = {
  key: string;
  label: string;
  value: string;
  /** The name of a value, or undefined when PlainDo does not know it. */
  show: (value: string) => string | undefined;
  save: (value: string) => unknown;
};
export type SettingChange = { setting: DeviceSetting; next: string };

const names = (options: Readonly<Record<string, string>>) => (value: string) => Object.hasOwn(options, value) ? options[value] : undefined;
const onOff = names({ on: 'On', off: 'Off' });
const shortcut = /^(?=.*(?:Ctrl|Alt)\+)(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|Space)$/u;
const reminders: Record<WindowsReminderKind, string> = { actions: 'Actions due today', ticklers: 'Ticklers', calendar: 'Calendar events', tasks: 'Task reminders' };

/**
 * The choices kept only on this device. Accounts, passwords, folders and App Lock are never part of it.
 * Views, contexts and Weekly Review are saved with the lists.
 */
export async function readDeviceSettings(): Promise<DeviceSetting[]> {
  const [countries, voice, capture] = await Promise.all([holidayCountries(), readVoiceRecordingSetting(), desktopAdapter?.capture ? readCaptureShortcut() : null]);
  const sort = readListSort();
  const reminding = readWindowsReminderPreferences();
  return [
    { key: 'theme', label: 'Theme', value: readAppearance(), save: (value) => setAppearance(value as Appearance),
      show: names({ system: 'System', light: 'Light', dark: 'Dark', amoled: isDesktop ? 'True black' : 'True Black' }) },
    { key: 'startupScreen', label: 'Startup screen', value: readStartupScreen(), save: (value) => saveStartupScreen(value as StartupScreen),
      show: names({ home: 'Home', nextActions: 'Next Actions' }) },
    { key: 'timeFormat', label: 'Time format', value: readTimeFormat(), save: (value) => saveTimeFormat(value === '12' ? '12' : '24'),
      show: names({ 24: '24-hour', 12: '12-hour' }) },
    { key: 'weekStart', label: 'Start of the week', value: readWeekStart(), save: (value) => saveWeekStart(value as WeekStart),
      show: names(weekStarts) },
    { key: 'defaultReminder', label: 'Default reminder', value: readDefaultReminder(), save: saveDefaultReminder,
      show: names(defaultReminders) },
    ...hasReminders ? [{ key: 'snoozeTime', label: 'Snooze time', value: readSnoozeTime(), show: names(snoozeTimes), save: (value: string) =>
      saveAndPublishSnoozeTime(value, () => isDesktop ? syncWindowsReminderPreferences() : publishSnoozeTime()).catch(() => undefined) }] : [],
    { key: 'afterCompletion', label: 'After completion', value: archiveOnCompletion() ? 'archive' : 'keep',
      save: (value) => saveArchiveOnCompletion(value === 'archive'), show: names({ keep: 'Keep in list', archive: 'Move to Archive' }) },
    { key: 'holidays', label: 'Holidays', value: readHolidayCountry(), save: saveHolidayCountry,
      show: (code) => code ? names(countries)(code) : 'Off' },
    ...voice.supported ? [{ key: 'voiceRecording', label: 'Voice recording', value: voice.enabled ? 'on' : 'off',
      save: (value: string) => saveVoiceRecordingSetting(value === 'on'), show: onOff }] : [],
    { key: 'lookForNewVersions', label: automaticUpdateLabel, value: readAutomaticUpdateCheck() ? 'on' : 'off',
      save: (value) => saveAutomaticUpdateCheck(value === 'on'), show: onOff },
    ...sortedListKeys.map((list) => {
      const name = list === 'Next Actions' ? list : list === 'todo.txt' ? 'All Actions' : listNames[list];
      return { key: `sort.${list}`, label: `Sort ${name} by`, value: sort[list] ?? 'default',
        save: (value: string) => saveListSort({ ...readListSort(), [list]: value as keyof typeof sortOptions }), show: names(sortOptions) };
    }),
    ...capture ? [{ key: 'captureShortcut', label: 'Quick Capture shortcut', value: capture, save: setCaptureShortcut,
      show: (value: string) => shortcut.test(value) ? value : undefined }] : [],
    ...desktopAdapter?.reminders ? Object.entries(reminders).map(([kind, label]) => ({ key: `reminders.${kind}`, label: `Reminders: ${label}`,
      value: reminding[kind as WindowsReminderKind] ? 'on' : 'off', show: onOff, save: (value: string) => {
        const next = saveDeviceWindowsReminderPreference(kind as WindowsReminderKind, value === 'on');
        // The saved choice is what counts. A portable build has no Windows delivery to update.
        return syncWindowsReminderPreferences(next).catch(() => undefined);
      } })) : [],
  ];
}

export function settingsFileText(settings: readonly DeviceSetting[]) {
  return JSON.stringify({ app: 'PlainDo', type: 'settings', format: 1,
    settings: Object.fromEntries(settings.map(({ key, value }) => [key, value])) }, null, 2) + '\n';
}

/** Checks the whole file before anything is saved. Choices this device does not have are left out. */
export function settingsFileChanges(text: string, settings: readonly DeviceSetting[]): SettingChange[] {
  const wrong = () => new Error('This is not a PlainDo settings file. Nothing changed.');
  let file: { app?: unknown; type?: unknown; format?: unknown; settings?: unknown } | null;
  try { file = JSON.parse(text.replace(/^\uFEFF/u, '')); }
  catch { throw wrong(); }
  if (file?.app !== 'PlainDo' || file.type !== 'settings') throw wrong();
  if (file.format !== 1) throw new Error('This file is from a newer PlainDo. Update PlainDo and try again. Nothing changed.');
  const values = file.settings;
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw wrong();
  return settings.flatMap((setting) => {
    if (!Object.hasOwn(values, setting.key)) return [];
    const next = (values as Record<string, unknown>)[setting.key];
    if (typeof next !== 'string' || setting.show(next) === undefined) {
      throw new Error(`PlainDo does not know the value for “${setting.label}” in this file. Nothing changed.`);
    }
    return next === setting.value ? [] : [{ setting, next }];
  });
}

/** Returns the names of the choices that could not be saved. */
export async function applySettingChanges(changes: readonly SettingChange[]) {
  const failed: string[] = [];
  for (const { setting, next } of changes) {
    try { await setting.save(next); }
    catch { failed.push(setting.label); }
  }
  return failed;
}

const native = <T>(payload: Record<string, unknown>) => invoke<T>('settings_file_native', { payload });
/** Asks where to save. False when the person closes the picker. */
export const saveSettingsFile = async (text: string) =>
  (await native<{ saved?: boolean }>({ action: 'save', name: 'PlainDo settings.json', text })).saved === true;
/** The text of the chosen file, or undefined when the person closes the picker. */
export const openSettingsFile = async () => (await native<{ text?: string }>({ action: 'open' })).text;
