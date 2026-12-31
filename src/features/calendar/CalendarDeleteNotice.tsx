// SPDX-License-Identifier: MIT
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { CalendarSync } from './useCalendarSync.ts';

export function CalendarDeleteNotice({ sync, toolbar = false }: { sync: CalendarSync; toolbar?: boolean }) {
  const notice = sync.deletions.filter(({ phase }) => phase === 'held').reduce<(typeof sync.deletions)[number] | undefined>(
    (latest, item) => !latest || latest.until <= item.until ? item : latest, undefined);
  const id = notice?.id;
  const hold = useRef(sync.holdDeleteUndo);
  hold.current = sync.holdDeleteUndo;
  useEffect(() => () => { if (id) hold.current(id, false); }, [id]);
  if (!notice && !sync.deletionError) return null;
  const count = notice?.projectCount ?? 0;
  const feedback = <div className="calendar-reschedule-notice"
    onPointerEnter={() => { if (id) sync.holdDeleteUndo(id, true); }}
    onPointerLeave={(event) => {
      if (id && !event.currentTarget.contains(document.activeElement)) sync.holdDeleteUndo(id, false);
    }}
    onFocus={() => { if (id) sync.holdDeleteUndo(id, true); }}
    onBlur={(event) => {
      if (id && !event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) sync.holdDeleteUndo(id, false);
    }}>
    {sync.deletionError && <span className="error" role="alert">{sync.deletionError}</span>}
    {notice && <>
      <span role="status">{notice.data === null ? 'Event deleted.' : 'Occurrence deleted.'}
        {count > 0 && ` Removed from ${count} ${count === 1 ? 'project' : 'projects'}.`}</span>
      <button type="button" className="text-button" onClick={() => void sync.undoDelete(notice.id)}>Undo</button>
    </>}
  </div>;
  const desktopNotice = toolbar ? document.getElementById('desktop-calendar-notice') : null;
  return desktopNotice ? createPortal(feedback, desktopNotice) : feedback;
}
