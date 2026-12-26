// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { DescendantChoice } from '../../application/recordLifecycle.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { windowsDesktop } from '../../platform/windows.ts';

type RecurrenceChoices = {
  rules: { value: string; warning?: string }[];
  chooseRule: boolean;
  projects: string[];
};
export type DescendantRecurrenceRequest = {
  line: number; raw: string; title: string; recurrenceWarning?: string; recurrenceChoices?: RecurrenceChoices;
};
export type LifecycleRequest = {
  descendants: number; exclusive: number; blockedDescendant?: string; recurrenceWarning?: string; members?: number;
  recurrenceChoices?: RecurrenceChoices;
  descendantRecurrence?: readonly DescendantRecurrenceRequest[];
};
export type RecurrenceSelection = { rule?: string | null; project?: string | null };
/** Choices stay tied to the subtask line and text they were shown for. */
export type DescendantRecurrenceSelection = { line: number; raw: string; recurrence: RecurrenceSelection };
type Picked = { rule: string; project: string };

function resolveRecurrence(choices: RecurrenceChoices | undefined, picked: Picked) {
  const selectedRule = choices?.rules[choices.chooseRule ? Number.parseInt(picked.rule, 10) : 0];
  const projectOptions = selectedRule && !selectedRule.warning ? choices?.projects : undefined;
  const skipRepeat = picked.rule === 'skip' || picked.project === 'skip';
  const ready = !choices || skipRepeat || !!selectedRule && (!projectOptions?.length || picked.project !== '');
  const recurrence: RecurrenceSelection | undefined = choices ? {
    rule: skipRepeat ? null : selectedRule?.value,
    project: picked.project === 'none' ? null : projectOptions?.[Number.parseInt(picked.project, 10)],
  } : undefined;
  return { selectedRule, projectOptions, ready, recurrence };
}

function RecurrenceFields({ choices, picked, onPick }: {
  choices: RecurrenceChoices;
  picked: Picked;
  onPick: (next: Picked) => void;
}) {
  const { selectedRule, projectOptions } = resolveRecurrence(choices, picked);
  return <>
    {choices.chooseRule && (
      <label className="completion-choice">
        <span>Repeat for the next occurrence</span>
        <select value={picked.rule} onChange={(event) => onPick({ rule: event.currentTarget.value, project: '' })}>
          <option value="" disabled>Choose a repeat</option>
          {choices.rules.map(({ value }, index) => <option key={value} value={index}>rec:{value}</option>)}
          <option value="skip">Complete without repeating</option>
        </select>
      </label>
    )}
    {!!projectOptions?.length && (
      <label className="completion-choice">
        <span>Project for the next occurrence</span>
        <select value={picked.project} onChange={(event) => onPick({ ...picked, project: event.currentTarget.value })}>
          <option value="" disabled>Choose a project</option>
          {projectOptions.map((tag, index) => <option key={tag} value={index}>+{tag}</option>)}
          <option value="none">No project</option>
          {!choices.chooseRule && <option value="skip">Complete without repeating</option>}
        </select>
      </label>
    )}
    {selectedRule?.warning && <p className="destination" role="note">{selectedRule.warning}</p>}
  </>;
}

export type DestructiveRequest =
  | { kind: 'cancel'; descendants: number; dependents: number; exclusive: number }
  | { kind: 'delete'; prerequisites: number; children: number; projectLinks: number;
      capturePath?: string; captureBusy?: boolean;
      attachments?: { path: string; shared: boolean; version?: string; unchecked?: boolean; waitingId?: string }[] };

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
  onClose: (
    choice?: DescendantChoice, cancelExclusive?: boolean, recurrence?: RecurrenceSelection,
    descendantRecurrence?: DescendantRecurrenceSelection[],
  ) => void;
}) {
  const [cancelExclusive, setCancelExclusive] = useState(false);
  const [parentPick, setParentPick] = useState<Picked>({ rule: '', project: '' });
  const [childPicks, setChildPicks] = useState<Record<string, Picked>>({});
  const dialog = useRecordDialog(trigger);
  const requestTitle = item.record.description || item.raw;
  const choices = request.recurrenceChoices;
  const { selectedRule, ready, recurrence } = resolveRecurrence(choices, parentPick);
  const warning = selectedRule?.warning ?? request.recurrenceWarning;
  const children = request.descendantRecurrence ?? [];
  const childKey = (child: DescendantRecurrenceRequest) => `${child.line}\n${child.raw}`;
  const childStates = children.map((child) => ({
    child, ...resolveRecurrence(child.recurrenceChoices, childPicks[childKey(child)] ?? { rule: '', project: '' }),
  }));
  const childrenReady = childStates.every((state) => state.ready);
  const childSelections = childStates.flatMap(({ child, recurrence: choice }) =>
    choice ? [{ line: child.line, raw: child.raw, recurrence: choice }] : []);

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
      {choices && <RecurrenceFields choices={choices} picked={parentPick} onPick={setParentPick} />}
      {warning && !selectedRule?.warning && <p className="destination" role="note">{warning}</p>}
      {children.length > 0 && (
        <fieldset className="completion-subtasks">
          <legend>Repeating subtasks</legend>
          {children.map((child) => {
            const key = childKey(child);
            return (
              <div key={key} className="completion-subtask">
                <p className="destination">{child.title}</p>
                {child.recurrenceChoices && (
                  <RecurrenceFields choices={child.recurrenceChoices} picked={childPicks[key] ?? { rule: '', project: '' }}
                    onPick={(next) => setChildPicks((current) => ({ ...current, [key]: next }))} />
                )}
                {child.recurrenceWarning && <p className="destination" role="note">{child.recurrenceWarning}</p>}
              </div>
            );
          })}
        </fieldset>
      )}
      {request.blockedDescendant && <p className="destination">{request.blockedDescendant}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back autoFocus onClick={onCancel}>Keep open</button>
        {request.descendants > 0 ? (
          <>
            <button type="button" className="primary" disabled={!!request.blockedDescendant || !ready || !childrenReady}
              onClick={() => onClose('complete', false, recurrence, childSelections)}>Complete all</button>
            <button type="button" className="text-button" disabled={!ready}
              onClick={() => onClose('cancel', false, recurrence)}>Cancel remaining subtasks</button>
          </>
        ) : <button type="button" className="primary" disabled={!ready}
          onClick={() => onClose(undefined, cancelExclusive, recurrence)}>Complete</button>}
      </div>
    </dialog>
  );
}

export function DestructiveDialog({ item, request, trigger, onDismiss, onConfirm }: {
  item: LocatedRecord;
  request: DestructiveRequest;
  trigger: HTMLElement | null;
  onDismiss: () => void;
  onConfirm: (cancelExclusive: boolean, selectedFiles: string[]) => void;
}) {
  const dialog = useRecordDialog(trigger);
  const [cancelExclusive, setCancelExclusive] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);

  const deleting = request.kind === 'delete';
  const capture = deleting && request.capturePath;
  const file = capture ? request.attachments?.[0] : undefined;
  const busy = deleting && request.captureBusy;
  const files = capture ? file?.version && !file.shared ? [file.path] : [] : selectedFiles;
  const isProject = item.file === 'projects.txt';
  const deleteLabel = isProject ? 'Delete project' : 'Delete item';
  const heading = deleting ? `${deleteLabel}?` : isProject ? 'Cancel project?' : 'Cancel item?';
  const confirm = !deleting ? 'Confirm cancellation' : files.length > 0
    ? files.length === 1 ? 'Delete both' : 'Delete item and files'
    : isProject ? deleteLabel : 'Delete';
  return <dialog ref={dialog} className={`destructive-dialog${deleting ? ' delete-record-dialog' : ''}${windowsDesktop ? ' windows-record-dialog' : ''}`} aria-labelledby="destructive-heading"
    onCancel={(event) => { event.preventDefault(); if (!busy) onDismiss(); }}>
    <h2 id="destructive-heading">{heading}</h2>
    <p>{item.record.description || item.raw}</p>
    {deleting ? <>
      {request.prerequisites > 0 && <p>Remove this prerequisite from {request.prerequisites} related {request.prerequisites === 1 ? 'item' : 'items'}.</p>}
      {request.children > 0 && <p>Detach {request.children} {request.children === 1 ? 'subtask' : 'subtasks'} and keep their records.</p>}
      {request.projectLinks > 0 && <p>Remove this project tag from {request.projectLinks} open {request.projectLinks === 1 ? 'item' : 'items'} and keep their records.</p>}
      {capture && (!file || busy) && <p role="status">Checking the file…</p>}
      {request.attachments?.map(({ path, shared, version, unchecked }) => {
        const name = path.split('/').at(-1);
        if (shared) return <p key={path}>{name} will be kept because another item links to it.</p>;
        if (capture) return unchecked ? <p key={path} role="alert">PlainDo could not verify the file. Try again when the collection is available.</p>
          : <p key={path}>{version ? <>Delete this item and its file. <strong>Undo</strong> restores both.</> : 'The file is already missing. Delete the item?'}</p>;
        if (unchecked) return <p key={path}>{name} will stay in the collection because PlainDo could not check it.</p>;
        if (!version) return null;
        return <label key={path} className="delete-attachment-choice">
          <input type="checkbox" checked={selectedFiles.includes(path)} onChange={(event) => {
            setSelectedFiles(event.currentTarget.checked ? [...selectedFiles, path] : selectedFiles.filter((selected) => selected !== path));
          }} />
          <span title={path}>Also delete {name}</span>
        </label>;
      })}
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
      <button type="button" className="text-button" data-android-back autoFocus disabled={busy} onClick={onDismiss}>{deleting ? 'Cancel' : 'Keep open'}</button>
      <button type="button" className={deleting ? 'text-button delete-record-button' : 'primary danger-button'}
        disabled={busy || Boolean(capture && (!file || file.unchecked))} onClick={() => onConfirm(cancelExclusive, files)}>{confirm}</button>
    </div>
  </dialog>;
}
