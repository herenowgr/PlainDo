// SPDX-License-Identifier: MIT
import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useModalDialog } from '../useModalDialog.ts';
import { leaveForm } from '../../application/unsavedChanges.ts';

export function DesktopCalendarMove({ close, children }: { close: () => void; children: ReactNode }) {
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const dialog = useModalDialog(trigger);
  useEffect(() => { dialog.current?.querySelector<HTMLElement>('#desktop-calendar-field-loss')?.focus(); }, [dialog]);
  return <dialog className="desktop-move-dialog desktop-calendar-move" ref={dialog} aria-labelledby="event-editor-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!dialog.current?.querySelector('button[type="submit"]:disabled')) leaveForm(close);
  }}>{children}</dialog>;
}

export function DesktopMove<T extends string>({ destinations, close, choose, children, copy, hint }: {
  copy?: boolean; hint?: string;
  destinations: ReadonlyArray<{ value: T; label: string }>;
  close: () => void;
  choose: (value: T, trigger: HTMLButtonElement) => void;
  children?: ReactNode;
}) {
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const dialog = useModalDialog(trigger);
  return <dialog className="desktop-move-dialog" ref={dialog} aria-labelledby="desktop-move-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    close();
  }}>
    <h2 id="desktop-move-title">{copy ? 'Copy' : 'Move'}</h2>
    {hint && <p>{hint}</p>}
    <ul className="desktop-move-destinations">
      {destinations.map(({ value, label }) => <li key={value}>
        <button type="button" className="desktop-plain-button" onClick={(event) => choose(value, event.currentTarget)}>
          <span>{label}</span><ChevronRight aria-hidden size={16} />
        </button>
      </li>)}
    </ul>
    <div className="desktop-move-actions">
      <button type="button" className="desktop-plain-button" data-android-back onClick={close}>{copy ? 'Cancel copy' : 'Cancel move'}</button>
    </div>
    {children}
  </dialog>;
}
