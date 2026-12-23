// SPDX-License-Identifier: MIT
import { invoke, isTauri } from '@tauri-apps/api/core';
import { windowsDesktop } from '../platform/windows.ts';

export type Appearance = 'system' | 'light' | 'dark' | 'amoled';
type StoredAppearance = { format: 1; revision: number; mode: Appearance };

const storageKey = 'ninelists.appearance';
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function browserAppearance(): Appearance {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === 'system' || saved === 'light' || saved === 'dark' || saved === 'amoled') return saved;
  } catch { /* An unavailable preference store uses the system theme. */ }
  return windowsDesktop ? 'dark' : 'system';
}

let appearance = browserAppearance();
let changes = 0;
const listeners = new Set<(mode: Appearance) => void>();
let writes = Promise.resolve();

export function readAppearance() {
  return appearance;
}

export function watchAppearance(listener: (mode: Appearance) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function applyAppearance() {
  const dark = appearance === 'system' ? systemDark.matches : appearance !== 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.appearance = appearance;
  if (isTauri()) {
    writes = writes.then(async () => {
      const highContrast = await invoke<boolean>('set_system_bar_appearance', { dark });
      if (highContrast) document.documentElement.dataset.contrast = 'more';
      else delete document.documentElement.dataset.contrast;
    }).catch(() => undefined);
  }
}

function updateAppearance(next: Appearance) {
  appearance = next;
  applyAppearance();
  try { window.localStorage.setItem(storageKey, next); }
  catch { /* Keep the choice for the current session. */ }
  for (const listener of listeners) listener(next);
}

export function setAppearance(next: Appearance) {
  changes += 1;
  updateAppearance(next);
  if (!isTauri()) return Promise.resolve();
  const write = writes.then(async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await invoke<StoredAppearance | null>('read_local_journal', { scope: 'appearance' });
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

export function loadAppearance() {
  applyAppearance();
  if (!isTauri()) return;
  const before = changes;
  void invoke<StoredAppearance | null>('read_local_journal', { scope: 'appearance' }).then((saved) => {
    if (changes !== before || !saved) return;
    if (saved.mode === 'system' || saved.mode === 'light' || saved.mode === 'dark' || saved.mode === 'amoled') updateAppearance(saved.mode);
  }).catch(() => undefined);
}

systemDark.addEventListener('change', applyAppearance);
// High contrast may have changed in Android's settings while PlainDo was in the background.
if (!windowsDesktop) window.addEventListener('plaindo:resumed', applyAppearance);
