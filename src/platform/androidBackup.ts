// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { invokeStoragePlugin } from './nativeStorage.ts';

export const androidBackupAvailable = import.meta.env?.TAURI_ENV_PLATFORM === 'android' && isTauri();

export interface AndroidBackupSummary {
  name: string;
  createdAt: number;
  files: number;
  bytes: number;
  scope: 'full' | 'lists';
  localCalendar?: boolean;
}

export interface AndroidRestoredCollection {
  destination: string;
  collectionName: string;
}

export const androidBackupStatus = () => invokeStoragePlugin<{ lastBackup?: AndroidBackupSummary }>(
  { action: 'backup_status' }, 'Could not load the last backup.');
export const createAndroidBackup = (expected: string) => invokeStoragePlugin<{ backup?: AndroidBackupSummary }>(
  { action: 'backup_create', expected }, 'Could not save this backup.');
export const chooseAndroidBackup = () => invokeStoragePlugin<{ backup?: AndroidBackupSummary }>(
  { action: 'backup_choose_source' }, 'Could not verify this backup.');
export const chooseAndroidRestoreDestination = () => invokeStoragePlugin<{ destination?: string }>(
  { action: 'backup_choose_restore_destination' }, 'Could not use that folder.');
export const restoreAndroidBackup = () => invokeStoragePlugin<AndroidRestoredCollection>(
  { action: 'backup_restore' }, 'Could not restore this backup.');
export const resetAndroidRestore = () => invokeStoragePlugin<void>(
  { action: 'backup_reset_restore' }, 'Could not clear the restore selection.');
