// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { isWindows } from '../platform/windows.ts';
import { browserAppearance, cacheAppearance, readSavedAppearance, saveAppearance, updateSystemBars } from '../platform/appearancePreference.ts';
import type { Appearance } from '../platform/appearancePreference.ts';

export type { Appearance } from '../platform/appearancePreference.ts';

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let appearance = browserAppearance();
let changes = 0;
const listeners = new Set<(mode: Appearance) => void>();

export function readAppearance() {
  return appearance;
}

export function watchAppearance(listener: (mode: Appearance) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function applyAppearance() {
  const dark = appearance === 'system' ? systemDark.matches : appearance !== 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.appearance = appearance;
  updateSystemBars(dark, (highContrast) => {
    if (highContrast) document.documentElement.dataset.contrast = 'more';
    else delete document.documentElement.dataset.contrast;
  });
}

function updateAppearance(next: Appearance) {
  appearance = next;
  applyAppearance();
  cacheAppearance(next);
  for (const listener of listeners) listener(next);
}

export function setAppearance(next: Appearance) {
  changes += 1;
  updateAppearance(next);
  return saveAppearance(next);
}

export function loadAppearance() {
  applyAppearance();
  if (!isTauri()) return;
  const before = changes;
  void readSavedAppearance().then((saved) => {
    if (changes !== before || !saved) return;
    if (saved.mode === 'system' || saved.mode === 'light' || saved.mode === 'dark' || saved.mode === 'amoled') updateAppearance(saved.mode);
  }).catch(() => undefined);
}

systemDark.addEventListener('change', applyAppearance);
// High contrast may have changed in Android's settings while PlainDo was in the background.
if (!isWindows) window.addEventListener('plaindo:resumed', applyAppearance);
