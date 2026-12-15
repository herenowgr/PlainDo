// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef } from 'react';

export function useModalDialog(trigger: HTMLElement | null, fallback?: HTMLElement | null) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      (trigger?.isConnected ? trigger : fallback)?.focus({ preventScroll: true });
    };
  }, [trigger, fallback]);
  return dialog;
}
