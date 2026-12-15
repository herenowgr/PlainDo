// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

export function CompactDialog({ title, busy, onCancel, children }: {
  title: string; busy?: boolean; onCancel: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  return <dialog ref={dialog} className="compact-dialog" aria-labelledby={heading} onCancel={(event) => {
    event.preventDefault();
    if (!busy) onCancel();
  }}>
    <h2 id={heading}>{title}</h2>
    {children}
  </dialog>;
}
