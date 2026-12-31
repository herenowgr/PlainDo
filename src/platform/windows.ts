// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';

import { adapterFor } from './desktopAdapter.ts';

const platform = import.meta.env?.TAURI_ENV_PLATFORM ?? import.meta.env?.MODE;
export const desktopAdapter = adapterFor(platform);
export const isWindows = platform === 'windows';
export const isDesktop = !!desktopAdapter || platform === 'linux' || platform === 'macos';
export const hasTelegram = !isDesktop || !!desktopAdapter?.telegram;
export const hasReminders = !isDesktop || !!desktopAdapter?.reminders;

export const closeQuickCapture = (saved = false) => invoke<void>('close_quick_capture', { saved });
export const fitQuickCapture = (height: number) => invoke<void>('fit_quick_capture', { height });
