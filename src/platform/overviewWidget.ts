// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import type { OverviewDay } from '../application/overviewWidget.ts';
import type { Appearance } from '../design/appearance.ts';

let updates = Promise.resolve();
let published = '';

/** Hands the next days to the Overview widget on the Android home screen. The data stays in PlainDo's private storage. */
export function publishOverview(appearance: Appearance, days: OverviewDay[]) {
  const update = updates.then(async () => {
    const overview = JSON.stringify({ appearance, days });
    if (overview === published) return;
    await invoke<void>('reminders_native', { payload: { action: 'overview', overview } });
    published = overview;
  });
  updates = update.catch(() => undefined);
  return update;
}
