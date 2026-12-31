// SPDX-License-Identifier: MIT
import { useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { canMoveRecordTo } from '../../application/recordEditor.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import { recordKey } from '../../core/rules/relationships.ts';

export function useRecordDrag({ records, inTransfer, dropOnCalendar, dropOnList }: {
  records: readonly LocatedRecord[];
  inTransfer: (row: LocatedRecord) => boolean;
  dropOnCalendar: (row: LocatedRecord, day: string, time: string) => void;
  dropOnList: (row: LocatedRecord, destination: EditableFile) => void;
}) {
  const dragged = useRef<{ item: LocatedRecord; pointer: number; x: number; y: number; active: boolean;
    frame: HTMLElement; target?: HTMLElement; opened?: HTMLDetailsElement }>(undefined);
  const suppressDragClick = useRef(false);

  function startRecordDrag(event: PointerEvent) {
    suppressDragClick.current = false;
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return;
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-desktop-record]') : null;
    const row = control && records.find((item) => recordKey(item) === control.dataset.desktopRecord);
    const frame = control?.closest<HTMLElement>('.desktop-frame');
    if (!control || !frame || !row || row.record.status !== 'open' || inTransfer(row)) return;
    control.setPointerCapture(event.pointerId);
    dragged.current = { item: row, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, frame };
  }

  function trackRecordDrag(event: PointerEvent) {
    const drag = dragged.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.active = true;
    drag.frame.dataset.recordDragging = '';
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const group = hit?.closest<HTMLDetailsElement>('[data-record-drop-group]');
    if (group && drag.frame.contains(group) && !group.open) { group.open = true; drag.opened = group; }
    const target = hit?.closest<HTMLElement>('[data-record-drop-list], [data-record-drop-date]');
    const destination = target?.dataset.recordDropList as EditableFile | undefined;
    const allowed = target && drag.frame.contains(target) && (!destination ||
      (drag.item.file !== destination && canMoveRecordTo(drag.item.file, destination))) ? target : undefined;
    if (allowed === drag.target) return;
    drag.target?.removeAttribute('data-record-drop-over');
    allowed?.setAttribute('data-record-drop-over', '');
    drag.target = allowed;
  }

  function endRecordDrag(event: PointerEvent, commitDrop = false) {
    const drag = dragged.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (commitDrop && drag.active) trackRecordDrag(event);
    dragged.current = undefined;
    drag.frame.removeAttribute('data-record-dragging');
    drag.target?.removeAttribute('data-record-drop-over');
    if (drag.opened) drag.opened.open = false;
    if (!drag.active) return;
    suppressDragClick.current = true;
    if (!commitDrop || !drag.target || inTransfer(drag.item)) return;
    const { recordDropList, recordDropDate, recordDropStart, recordDropQuarters, recordDropSlot } = drag.target.dataset;
    if (recordDropDate) {
      const quarter = Math.max(0, Math.min(Number(recordDropQuarters) - 1,
        Math.floor((event.clientY - drag.target.getBoundingClientRect().top) / Number(recordDropSlot))));
      const minute = Number(recordDropStart) + quarter * 15;
      const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      dropOnCalendar(drag.item, recordDropDate, time);
    } else if (recordDropList) {
      dropOnList(drag.item, recordDropList as EditableFile);
    }
  }

  function preventDragClick(event: MouseEvent) {
    if (suppressDragClick.current && event.detail) {
      event.preventDefault();
      event.stopPropagation();
      suppressDragClick.current = false;
    }
  }

  return { startRecordDrag, trackRecordDrag, endRecordDrag, preventDragClick };
}
