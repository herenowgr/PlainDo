// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';

/** Native App Lock contract shared by the Android and Windows adapters. */
export type AppLockStatus = { supported: boolean; enabled: boolean; locked: boolean };
export type AppLockAction = 'status' | 'enable' | 'unlock' | 'lock' | 'disable';

/**
 * Windows emits this as a Tauri event. Android dispatches a cancelable window CustomEvent with the
 * same name and the status as `detail`; the page acknowledges with preventDefault after the gate commits.
 */
export const appLockChangedEvent = 'plaindo:app-lock-changed';

export function parseAppLockStatus(value: unknown): AppLockStatus | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { supported, enabled, locked } = value as Record<string, unknown>;
  if (typeof supported !== 'boolean' || typeof enabled !== 'boolean' || typeof locked !== 'boolean') return undefined;
  return { supported, enabled, locked };
}

/** Never log the payload: it may carry the Windows passcode. */
export async function callAppLock(action: AppLockAction, passcode?: string): Promise<AppLockStatus> {
  const payload = passcode === undefined ? { action } : { action, passcode };
  const status = parseAppLockStatus(await invoke<unknown>('app_lock_native', { payload }));
  if (!status) throw new Error('App Lock returned an unexpected status.');
  return status;
}
