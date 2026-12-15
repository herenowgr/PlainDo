// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef, useState } from 'react';
import type { DescendantChoice } from '../../application/recordLifecycle.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';

export type LifecycleRequest = {
  descendants: number; exclusive: number; blockedDescendant?: string; recurrenceWarning?: string; members?: number;
};

export type DestructiveRequest =
  | { kind: 'cancel'; descendants: number; dependents: number; exclusive: number }
  | { kind: 'delete'; prerequisites: number; children: number; projectLinks: number };

function useRecordDialog(trigger: HTMLElement | null) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  return dialog;
}

export function CompletionDialog({ item, request, trigger, onCancel, onClose }: {
  item: LocatedRecord;
  request: LifecycleRequest;
  trigger: HTMLElement | null;
  onCancel: () => void;
  onClose: (choice?: DescendantChoice, cancelExclusive?: boolean) => void;
}) {
  const [cancelExclusive, setCancelExclusive] = useState(false);
  const dialog = useRecordDialog(trigger);
  const requestTitle = item.record.description || item.raw;

  return (
    <dialog ref={dialog} className="completion-dialog" aria-labelledby="completion-heading"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}>
      <h2 id="completion-heading">{item.file === 'projects.txt' ? 'Complete project?' : 'Complete item?'}</h2>
      <p className="destination">{requestTitle}</p>
      {request.descendants > 0 && (
        <p className="destination">{request.descendants} open {request.descendants === 1 ? 'subtask' : 'subtasks'} will be closed with this action.</p>
      )}
      {request.exclusive > 0 && (
        <label className="confirmation">
          <input type="checkbox" checked={cancelExclusive} onChange={(event) => setCancelExclusive(event.currentTarget.checked)} />
          Also cancel {request.exclusive} {request.exclusive === 1 ? 'item' : 'items'} belonging only to this project
        </label>
      )}
      {!!request.members && (
        <p className="destination">
          {request.members} open {request.members === 1 ? 'item keeps' : 'items keep'} the project tag and will show “no active project” for review.
        </p>
      )}
      {request.recurrenceWarning && <p className="destination" role="note">{request.recurrenceWarning}</p>}
      {request.blockedDescendant && <p className="destination">{request.blockedDescendant}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back autoFocus onClick={onCancel}>Keep open</button>
        {request.descendants > 0 ? (
          <>
            <button type="button" className="primary" disabled={!!request.blockedDescendant}
              onClick={() => onClose('complete')}>Complete all</button>
            <button type="button" className="text-button" onClick={() => onClose('cancel')}>Cancel remaining subtasks</button>
          </>
        ) : <button type="button" className="primary" onClick={() => onClose(undefined, cancelExclusive)}>Complete</button>}
      </div>
    </dialog>
  );
}

export function DestructiveDialog({ item, request, trigger, onDismiss, onConfirm }: {
  item: LocatedRecord;
  request: DestructiveRequest;
  trigger: HTMLElement | null;
  onDismiss: () => void;
  onConfirm: (cancelExclusive: boolean) => void;
}) {
  const dialog = useRecordDialog(trigger);
  const [cancelExclusive, setCancelExclusive] = useState(false);

  const deleting = request.kind === 'delete';
  const isProject = item.file === 'projects.txt';
  const deleteLabel = isProject ? 'Delete project' : 'Delete item';
  const heading = deleting ? `${deleteLabel}?` : isProject ? 'Cancel project?' : 'Cancel item?';
  const confirm = deleting ? request.prerequisites ? 'Delete and remove dependency'
    : request.children || request.projectLinks ? 'Delete and remove links' : deleteLabel : 'Confirm cancellation';
  return <dialog ref={dialog} className="destructive-dialog" aria-labelledby="destructive-heading"
    onCancel={(event) => { event.preventDefault(); onDismiss(); }}>
    <h2 id="destructive-heading">{heading}</h2>
    <p>{item.record.description || item.raw}</p>
    {deleting ? <>
      {request.prerequisites > 0 && <p>Remove this prerequisite from {request.prerequisites} related {request.prerequisites === 1 ? 'item' : 'items'}.</p>}
      {request.children > 0 && <p>Detach {request.children} {request.children === 1 ? 'subtask' : 'subtasks'} and keep their records.</p>}
      {request.projectLinks > 0 && <p>Remove this project tag from {request.projectLinks} open {request.projectLinks === 1 ? 'item' : 'items'} and keep their records.</p>}
    </> : <>
      {request.descendants > 0 && <p>{request.descendants} open {request.descendants === 1 ? 'subtask' : 'subtasks'} will also be cancelled.</p>}
      {request.dependents > 0 && <p>{request.dependents} open {request.dependents === 1 ? 'item waits' : 'items wait'} for this.
        A cancelled item doesn’t count as completed, so {request.dependents === 1 ? 'it stays' : 'they stay'} blocked until you remove the prerequisite.</p>}
      {request.exclusive > 0 && <label className="confirmation">
        <input type="checkbox" checked={cancelExclusive} onChange={(event) => setCancelExclusive(event.currentTarget.checked)} />
        Also cancel {request.exclusive} {request.exclusive === 1 ? 'item' : 'items'} belonging only to this project
      </label>}
    </>}
    <div className="record-controls">
      <button type="button" className="text-button" data-android-back autoFocus onClick={onDismiss}>{deleting ? isProject ? 'Keep project' : 'Keep item' : 'Keep open'}</button>
      <button type="button" className="primary danger-button" onClick={() => onConfirm(cancelExclusive)}>{confirm}</button>
    </div>
  </dialog>;
}
