// SPDX-License-Identifier: MIT
import { ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { version as appVersion } from '../../../package.json';
import { weeklyReviewDays } from '../../core/models/weeklyReview.ts';
import { SettingsRow } from '../../design/SettingsRow.tsx';
import type { JournalDocument } from '../../repository/localJournal.ts';
import { AppLockSettings } from '../app-lock/AppLockSettings.tsx';
import { AddOnsSection } from './AddOnsSettings.tsx';
import { AppearanceSettings } from './AppearanceSettings.tsx';
import { CompletionSettings } from './CompletionSettings.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import { SettingsTransfer } from './SettingsTransfer.tsx';
import { UpdateCheckSettings, VersionSettings } from './VersionSettings.tsx';
import type { WeeklyReviewSettings } from './WeeklyReviewSettings.tsx';

export function AndroidSettingsPage({
  androidBackupSettings, calendarSettings, openWeeklyReview, weeklySettings, settingsImports, contextCount, openContexts,
  reminderSettings, telegram, openTelegram, settingsImported, openHelp,
}: {
  androidBackupSettings?: ReactNode;
  calendarSettings?: ReactNode;
  openWeeklyReview?: () => void;
  weeklySettings: ComponentProps<typeof WeeklyReviewSettings>['initial'];
  settingsImports: number;
  contextCount: number;
  openContexts: () => void;
  reminderSettings: ReactNode;
  telegram: JournalDocument['telegram'];
  openTelegram: () => void;
  settingsImported: () => void;
  openHelp: () => void;
}) {
  return <>
    {androidBackupSettings}
    {calendarSettings}
    <SettingsGroup title="Lists" id="lists-settings-heading">
      {openWeeklyReview && <button type="button" className="list-link settings-row-trigger" onClick={openWeeklyReview}>
        <SettingsRow label="Weekly Review" value={weeklySettings.enabled ? weeklyReviewDays[weeklySettings.day] : 'Off'} />
      </button>}
      <CompletionSettings key={`completion-${settingsImports}`} />
      <button type="button" className="list-link settings-row-trigger" onClick={openContexts}>
        <SettingsRow label="Contexts" value={String(contextCount)} />
      </button>
    </SettingsGroup>
    <AppearanceSettings key={`appearance-${settingsImports}`} desktop={false} />
    {reminderSettings}
    <SettingsGroup title="Privacy" id="privacy-settings-heading">
      <AppLockSettings desktop={false} />
    </SettingsGroup>
    <AddOnsSection saved={telegram} onOpen={openTelegram} />
    <SettingsGroup title="More" id="more-settings-heading">
      <SettingsTransfer onImported={settingsImported} />
      <button type="button" className="list-link" onClick={openHelp}>
        Help <ChevronRight aria-hidden size={16} />
      </button>
    </SettingsGroup>
    <SettingsGroup title="Updates" id="updates-settings-heading">
      <VersionSettings version={appVersion} />
      <UpdateCheckSettings desktop={false} />
    </SettingsGroup>
  </>;
}
