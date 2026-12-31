// SPDX-License-Identifier: MIT
import { useEffect, useRef } from 'react';

export function useModalDialog(trigger: HTMLElement | null, fallback?: HTMLElement | null, restore: 'nearby' | 'trigger' = 'nearby') {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const menu = restore === 'nearby' && trigger?.matches('.record-row .record-action-menu > summary') && trigger;
    const content = menu && menu.closest('.page-content');
    const summaries = content ? [...content.querySelectorAll<HTMLElement>('.record-row .record-action-menu > summary')] : [];
    const index = menu ? summaries.indexOf(menu) : -1;
    const next = index < 0 ? undefined : summaries[index + 1] ?? summaries[index - 1];
    element?.showModal();
    return () => {
      element?.close();
      const replacement = restore === 'nearby' ? fallback ?? next : null;
      const target = trigger?.isConnected ? trigger : replacement;
      if (!target?.isConnected) return;
      target.focus({ preventScroll: restore === 'nearby' });
      if (target.matches(':focus-visible')) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
  }, [trigger, fallback, restore]);
  return dialog;
}
