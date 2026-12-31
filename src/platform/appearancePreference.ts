// SPDX-License-Identifier: MIT
import { invoke, isTauri } from '@tauri-apps/api/core';

export type Appearance = 'system' | 'light' | 'dark' | 'amoled';
type StoredAppearance = { format: 1; revision: number; mode: Appearance };

const storageKey = 'ninelists.appearance';

export function browserAppearance(): Appearance {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === 'system' || saved === 'light' || saved === 'dark' || saved === 'amoled') return saved;
  } catch { /* An unavailable preference store uses the default theme. */ }
  return 'dark';
}

// Native bar updates and journal writes follow the order of theme changes.
let writes = Promise.resolve();

export function cacheAppearance(mode: Appearance) {
  try { window.localStorage.setItem(storageKey, mode); }
  catch { /* Keep the choice for the current session. */ }
}

export function readSavedAppearance() {
  return invoke<StoredAppearance | null>('read_local_journal', { scope: 'appearance' });
}

export function saveAppearance(next: Appearance) {
  if (!isTauri()) return Promise.resolve();
  const write = writes.then(async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await readSavedAppearance();
      if (current?.mode === next) return;
      const expected = current?.revision ?? null;
      const result = await invoke<{ saved: boolean }>('commit_local_journal', {
        scope: 'appearance', expected, next: { format: 1, revision: (expected ?? -1) + 1, mode: next },
      });
      if (result.saved) return;
    }
    throw new Error('The saved theme changed. Try again.');
  });
  writes = write.catch(() => undefined);
  return write;
}

export function updateSystemBars(dark: boolean, applyContrast: (highContrast: boolean) => void) {
  if (!isTauri()) return;
  writes = writes.then(async () => {
    applyContrast(await invoke<boolean>('set_system_bar_appearance', { dark }));
  }).catch(() => undefined);
}
