// SPDX-License-Identifier: MIT
type DesktopAdapter = {
  folder: string;
  settingsTransfer?: boolean;
  updates?: boolean;
  telegram?: boolean;
  backup?: string;
  externalPaths?: 'windows' | 'linux' | 'macos';
  importFiles?: boolean;
  recoverDeletions?: boolean;
  mail?: boolean;
  reminders?: string;
  capture: boolean;
  recorder?: boolean;
};

declare global {
  interface Window { __PLAINDO_APPIMAGE__?: boolean }
}

// A desktop target without a registered folder service must never open Android storage.
export const adapterFor = (platform?: string): DesktopAdapter | undefined => platform === 'windows'
  ? {
      folder: 'windows_folder_native', backup: 'windows_backup_native', externalPaths: 'windows',
      settingsTransfer: true, updates: true, telegram: true,
      importFiles: true, mail: true, reminders: 'take_windows_reminder_activation', capture: true, recorder: true,
    }
  : platform === 'linux' ? {
      folder: 'linux_folder_native', externalPaths: 'linux', importFiles: true, recoverDeletions: true, capture: true,
      updates: globalThis.window?.__PLAINDO_APPIMAGE__ === true,
    } : undefined;
