// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { windowsDesktop } from '../../platform/windows.ts';
import { placeRowMenu } from '../desktop/rowMenu.ts';
import { useModalDialog } from '../useModalDialog.ts';

// @design-system FC-3223
function ActionSheet({ title, trigger, onClose, children }: {
  title: string; trigger: HTMLElement; onClose: () => void; children: ReactNode;
}) {
  const dialog = useModalDialog(trigger);
  const heading = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus({ preventScroll: true }); }, []);
  return <dialog ref={dialog} className="select-dialog record-action-sheet" aria-labelledby={heading}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="select-dialog-content">
      <h2 id={heading}>{title}</h2>
      <div className="row-menu-content record-action-choices" onClick={(event) => {
        // The row action runs first so its confirmation can find the original trigger.
        if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) onClose();
      }}>{children}</div>
      <button ref={cancel} type="button" className="text-button record-sheet-cancel" data-android-back onClick={onClose}>Cancel</button>
    </div>
  </dialog>;
}

// @design-system FC-3221
export function RowActions({ title, children }: { title: string; children: ReactNode }) {
  const [trigger, setTrigger] = useState<HTMLButtonElement>();
  const label = `More actions for ${title}`;
  if (windowsDesktop) return <details className="row-menu record-action-menu" onToggle={(event) => {
    const menu = event.currentTarget;
    const panel = menu.querySelector<HTMLElement>('.record-action-overlay');
    if (!panel) return;
    if (!menu.open) panel.removeAttribute('style');
    else if (!panel.style.inset) placeRowMenu(menu, panel);
  }}>
    <summary aria-label={label}><Ellipsis aria-hidden size={20} /></summary>
    <div className="row-menu-content desktop-context-menu record-action-overlay">{children}</div>
  </details>;
  return <>
    <button type="button" className="text-button record-action-trigger" aria-label={label}
      aria-haspopup="dialog" aria-expanded={!!trigger} onClick={(event) => setTrigger(event.currentTarget)}>
      <Ellipsis aria-hidden size={20} />
    </button>
    {trigger && <ActionSheet title={title} trigger={trigger} onClose={() => setTrigger(undefined)}>{children}</ActionSheet>}
  </>;
}
