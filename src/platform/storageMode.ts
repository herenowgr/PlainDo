// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { StorageProvider } from '../application/storageSwitch.ts';

type StoredMode = { format: 1; revision: number; mode: StorageProvider };
const browserKey = 'plaindo.storage-mode.v1';
const valid = (mode: unknown): mode is StorageProvider => mode === 'folder' || mode === 'webdav';

/** The storage chosen on this device, or null before the first choice. */
export async function readStorageMode(): Promise<StorageProvider | null> {
  if (!isTauri()) {
    const saved = window.localStorage.getItem(browserKey);
    return valid(saved) ? saved : null;
  }
  const saved = await invoke<StoredMode | null>('read_local_journal', { scope: 'storage' });
  return valid(saved?.mode) ? saved.mode : null;
}

export async function writeStorageMode(mode: StorageProvider): Promise<void> {
  if (!isTauri()) {
    window.localStorage.setItem(browserKey, mode);
    return;
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await invoke<StoredMode | null>('read_local_journal', { scope: 'storage' });
    if (current?.mode === mode) return;
    const expected = current?.revision ?? null;
    const result = await invoke<{ saved: boolean }>('commit_local_journal', {
      scope: 'storage', expected, next: { format: 1, revision: (expected ?? -1) + 1, mode },
    });
    if (result.saved) return;
  }
  throw new Error('The storage choice could not be saved. Try again.');
}
