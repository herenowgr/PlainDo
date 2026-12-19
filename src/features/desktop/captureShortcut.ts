// SPDX-License-Identifier: MIT
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';

export const captureShortcutLabel = 'Ctrl+Shift+Space';
export const openQuickCapture = () => invoke<void>('open_quick_capture');

export function useCaptureShortcut() {
  const [status, setStatus] = useState<number>();
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let registrationChanged = false;
    const listening = listen<number>('capture-shortcut-changed', ({ payload }) => {
      registrationChanged = true;
      if (active) setStatus(payload);
    });
    void listening.catch(() => undefined).then(async () => {
      if (!active) return;
      const current = await invoke<number>('capture_shortcut_status');
      if (active && !registrationChanged) setStatus(current);
    }).catch(() => undefined);
    return () => { active = false; void listening.then((unlisten) => unlisten()).catch(() => undefined); };
  }, []);
  return { label: status === 1 ? captureShortcutLabel : 'No active shortcut', unavailable: status === 2 };
}
