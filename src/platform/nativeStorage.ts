// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke } from '@tauri-apps/api/core';

export async function invokeStoragePlugin<T>(payload: Record<string, unknown>, fallback: string): Promise<T> {
  try { return await invoke<T>('webdav_native', { payload }); }
  catch (error) {
    const message = (error as { message?: unknown } | null)?.message;
    throw new Error(typeof message === 'string' ? message : fallback);
  }
}
