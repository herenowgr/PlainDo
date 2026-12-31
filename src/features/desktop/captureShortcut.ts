// SPDX-License-Identifier: MIT
import { desktopAdapter } from '../../platform/windows.ts';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';

type CaptureShortcutStatus = { label: string | null; unavailable: boolean; supported?: boolean };

export const openQuickCapture = () => invoke<void>('open_quick_capture');
export const setCaptureShortcut = (shortcut: string) => invoke<CaptureShortcutStatus>('set_capture_shortcut', { shortcut });

/** The active shortcut, or null if this session has no registered shortcut. */
export const readCaptureShortcut = () => invoke<CaptureShortcutStatus>('capture_shortcut_status').then(({ label }) => label, () => null);

export function useCaptureShortcut() {
  const [status, setStatus] = useState<CaptureShortcutStatus>();
  useEffect(() => {
    if (!desktopAdapter?.capture || !isTauri()) return;
    let active = true;
    let registrationChanged = false;
    const listening = listen<CaptureShortcutStatus>('capture-shortcut-changed', ({ payload }) => {
      registrationChanged = true;
      if (active) setStatus(payload);
    });
    void listening.catch(() => undefined).then(async () => {
      if (!active) return;
      const current = await invoke<CaptureShortcutStatus>('capture_shortcut_status');
      if (active && !registrationChanged) setStatus(current);
    }).catch(() => undefined);
    return () => { active = false; void listening.then((unlisten) => unlisten()).catch(() => undefined); };
  }, []);
  const supported = status?.supported !== false;
  const label = supported ? status?.label ?? 'No active shortcut' : 'Global shortcuts are unavailable in this session.';
  return { label, activeLabel: status?.label ?? null,
    unavailable: status?.unavailable ?? false, available: supported && status !== undefined, native: isTauri(), setStatus };
}
