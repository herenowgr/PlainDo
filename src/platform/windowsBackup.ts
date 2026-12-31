// SPDX-License-Identifier: MIT
import { desktopAdapter } from './windows.ts';
import { invoke } from '@tauri-apps/api/core';

export type RestoreMode = 'new' | 'existing';

export interface Backup {
  path: string;
  scope: 'lists' | 'full';
  createdAt: number;
  files: number;
  localCalendar?: boolean;
  recoveryPoint?: boolean;
}

export interface BackupStatus {
  daily: boolean;
  keepBackups?: number | null;
  retentionWarning?: string;
  destination?: string;
  lastBackup?: Backup;
  history?: Backup[];
}

export interface RestorePlan {
  token: string;
  destination: string;
  overwrite: string[];
  add: string[];
}

export interface RestoreResult {
  destination: string;
  refreshCollection: boolean;
}

export type SettingsAction =
  | { action: 'status' | 'choose_destination' | 'create' | 'export_lists' }
  | { action: 'configure'; daily: boolean }
  | { action: 'configure_retention'; keepBackups: number | null };

type BackupAction = SettingsAction
  | { action: 'choose_backup' }
  | { action: 'select_backup'; path: string }
  | { action: 'choose_restore_destination'; mode: RestoreMode }
  | { action: 'restore'; token: string; confirmOverwrite: boolean }
  | { action: 'restore_local_calendar'; confirmReplace: true };

export function backupCommand<T>(payload: BackupAction) {
  if (!desktopAdapter?.backup) return Promise.reject(new Error('Backup is unavailable.'));
  return invoke<T>(desktopAdapter.backup, { payload });
}
