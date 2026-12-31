// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { desktopAdapter, isDesktop } from './windows.ts';

export async function invokeStoragePlugin<T>(payload: Record<string, unknown>, fallback: string): Promise<T> {
  const command = isDesktop ? desktopAdapter?.folder : 'webdav_native';
  if (!command) throw new Error(fallback);
  try { return await invoke<T>(command, { payload }); }
  catch (error) {
    const message = (error as { message?: unknown } | null)?.message;
    throw new Error(typeof message === 'string' ? message : fallback);
  }
}
