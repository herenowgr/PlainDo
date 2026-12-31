// SPDX-License-Identifier: MIT
import { desktopAdapter } from '../../platform/windows.ts';
import type { ComponentProps, ReactNode } from 'react';
import { version as appVersion } from '../../../package.json';
import type { JournalDocument } from '../../repository/localJournal.ts';
import { AppLockSettings } from '../app-lock/AppLockSettings.tsx';
import { DesktopReminderSettings } from '../desktop/DesktopReminderSettings.tsx';
import { CaptureShortcutSettings, DesktopSettingsCategories, DesktopSetupSettings } from '../desktop/DesktopSettings.tsx';
import type { DesktopSetting } from '../desktop/DesktopSettings.tsx';
import { DesktopAddOnsSettings } from './AddOnsSettings.tsx';
import { AppearanceSettings } from './AppearanceSettings.tsx';
import { CompletionSettings } from './CompletionSettings.tsx';
import { ContextSettings } from './ContextSettings.tsx';
import { SettingsTransfer } from './SettingsTransfer.tsx';
import { UpdateCheckSettings, VersionSettings } from './VersionSettings.tsx';
import { WeeklyReviewSettings } from './WeeklyReviewSettings.tsx';

export function DesktopSettingsPage({
  desktopSetting, open, close, children, calendarSettings, desktopBackupSettings, hasSyncPanel, deviceFolder,
  telegram, contexts, canConfigureReview, weeklySettings, saveWeeklyReview, openDesktopSetup, settingsImported,
}: {
  desktopSetting?: DesktopSetting;
  open: (section: DesktopSetting) => void;
  close: () => void;
  children: ReactNode;
  calendarSettings?: ReactNode;
  desktopBackupSettings?: ReactNode;
  hasSyncPanel: boolean;
  deviceFolder: boolean;
  telegram: JournalDocument['telegram'];
  contexts: ComponentProps<typeof ContextSettings>;
  canConfigureReview: boolean;
  weeklySettings: ComponentProps<typeof WeeklyReviewSettings>['initial'];
  saveWeeklyReview: ComponentProps<typeof WeeklyReviewSettings>['onSave'];
  openDesktopSetup?: ComponentProps<typeof DesktopSetupSettings>['setup'];
  settingsImported: () => void;
}) {
  return <div className={desktopSetting ? 'desktop-settings-layout' : undefined} style={desktopSetting ? undefined : { display: 'contents' }}>
    {desktopSetting && <DesktopSettingsCategories active={desktopSetting === 'Contexts' ? 'Lists' : desktopSetting}
      open={open} />}
    <div className={desktopSetting ? 'desktop-settings-detail' : undefined} style={desktopSetting ? undefined : { display: 'contents' }}>
      {desktopSetting && desktopSetting !== 'Appearance' && desktopSetting !== 'Add-ons' &&
        (desktopSetting !== 'Calendar' || !calendarSettings) && <h2 id="desktop-setting-heading" tabIndex={-1}>{desktopSetting === 'Contexts' ? 'Lists' : desktopSetting}</h2>}
      {children}
      {desktopSetting === 'Storage' && (desktopBackupSettings ?? (!hasSyncPanel && <p>Storage is available in the Windows app.</p>))}
      {desktopSetting === 'Calendar' && calendarSettings}
      {desktopSetting === 'Add-ons' && <DesktopAddOnsSettings deviceFolder={deviceFolder} saved={telegram} />}
      {(desktopSetting === 'Lists' || desktopSetting === 'Contexts') && <>
        {canConfigureReview && <WeeklyReviewSettings desktop initial={weeklySettings} footer={null}
          onBack={close} onSave={saveWeeklyReview} />}
        <CompletionSettings />
        <ContextSettings key={desktopSetting} {...contexts} initiallyOpen={desktopSetting === 'Contexts'} />
      </>}
      {desktopSetting === 'Reminders' && desktopAdapter?.reminders && <DesktopReminderSettings />}
      {desktopSetting === 'Appearance' && <><AppearanceSettings desktop />{desktopAdapter?.capture && <CaptureShortcutSettings />}</>}
      {desktopSetting === 'Privacy' && <AppLockSettings desktop />}
      {desktopSetting === 'Updates' && desktopAdapter?.updates && <>
        <UpdateCheckSettings desktop />
        <VersionSettings desktop version={appVersion} />
      </>}
      {desktopSetting === 'Setup' && <DesktopSetupSettings setup={openDesktopSetup}>
        {desktopAdapter?.settingsTransfer && <SettingsTransfer desktop onImported={settingsImported} />}
      </DesktopSetupSettings>}
    </div>
  </div>;
}
