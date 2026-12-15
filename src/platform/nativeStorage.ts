// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke } from '@tauri-apps/api/core';
import { windowsDesktop } from './windows.ts';

export async function invokeStoragePlugin<T>(payload: Record<string, unknown>, fallback: string): Promise<T> {
  const command = windowsDesktop ? 'windows_folder_native' : 'webdav_native';
  try { return await invoke<T>(command, { payload }); }
  catch (error) {
    const message = (error as { message?: unknown } | null)?.message;
    throw new Error(typeof message === 'string' ? message : fallback);
  }
}
