// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useModalDialog } from '../useModalDialog.ts';

export function DesktopCalendarMove({ close, children }: { close: () => void; children: ReactNode }) {
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const dialog = useModalDialog(trigger);
  useEffect(() => { dialog.current?.querySelector<HTMLElement>('#desktop-calendar-field-loss')?.focus(); }, [dialog]);
  return <dialog className="desktop-move-dialog desktop-calendar-move" ref={dialog} aria-labelledby="event-editor-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!dialog.current?.querySelector('button[type="submit"]:disabled')) close();
  }}>{children}</dialog>;
}

export const recordDragType = 'application/x-plaindo-record';

export function DesktopMove<T extends string>({ destinations, close, choose, children }: {
  destinations: ReadonlyArray<{ value: T; label: string }>;
  close: () => void;
  choose: (value: T) => void;
  children?: ReactNode;
}) {
  const [picked, setPicked] = useState<T | ''>('');
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const dialog = useModalDialog(trigger);
  return <dialog className="desktop-move-dialog" ref={dialog} aria-labelledby="desktop-move-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    close();
  }}>
    <h2 id="desktop-move-title">Move to</h2>
    <form className="desktop-move-form" onSubmit={(event) => {
      event.preventDefault();
      if (picked) choose(picked);
    }}>
      <label>Destination<select value={picked} required autoFocus onChange={(event) => setPicked(event.currentTarget.value as T)}>
        <option value="">Choose a destination</option>
        {destinations.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <div className="desktop-move-actions">
        <button type="submit" className="primary">Continue</button>
        <button type="button" className="desktop-plain-button" data-android-back onClick={close}>Cancel move</button>
      </div>
    </form>
    {children}
  </dialog>;
}
