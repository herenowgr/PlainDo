// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { checklistVersion, createNamedChecklist, deleteChecklist, uncheckedItemProblem } from '../../application/checklists.ts';
import type { ChecklistDeletion, ChecklistFiles } from '../../application/checklists.ts';
import { availableChecklistPath, checklistFileName, checklistName, checklistPath, isTemplatePath, templateFolder } from '../../core/models/checklists.ts';
import { useModalDialog } from '../useModalDialog.ts';

export function ChecklistNameHint({ id, name, path, kind }: { id: string; name: string; path?: string; kind: 'template' | 'checklist' }) {
  const filename = path && `${checklistName(path)}.txt`;
  const duplicate = path && checklistName(path) !== checklistFileName(name);
  return <div id={id} role="status" className="checklist-name-hint">
    {duplicate ? <>A {kind} with this name already exists. This {kind} will be saved as <code>{filename}</code>.</>
      : filename && <>Filename: <code>{filename}</code></>}
  </div>;
}

export function checklistSavedNameNotice(path: string, expectedPath: string, kind: 'template' | 'checklist') {
  if (path === expectedPath) return undefined;
  return `That name was taken while saving. The ${kind} was saved as ${checklistName(path)}.txt.`;
}

export function NewChecklistDialog({ files, asTemplate, known, trigger, offline = false, draftPath, onCancel, onCreated }: {
  files: ChecklistFiles;
  asTemplate: boolean;
  known: readonly string[];
  trigger: HTMLElement;
  offline?: boolean;
  draftPath?: string;
  onCancel: () => void;
  onCreated: (path: string, notice?: string) => void;
}) {
  const dialog = useModalDialog(trigger);
  const field = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [name, setName] = useState('');
  const [items, setItems] = useState('');
  const [busy, setBusy] = useState(false);
  const [nameError, setNameError] = useState('');
  const [problem, setProblem] = useState('');
  const kind = asTemplate ? 'template' : 'checklist';
  const path = availableChecklistPath(name, new Set(known), asTemplate ? templateFolder : undefined);
  const showFilename = !!path && (asTemplate || path !== checklistPath(name));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (saving.current) return;
    if (!path) {
      setNameError(`Enter a name for the ${kind}.`);
      field.current?.focus();
      return;
    }
    if (draftPath && checklistFileName(name) === checklistName(draftPath)) {
      setNameError('Choose a different name.');
      field.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    setProblem('');
    try {
      if (draftPath && files.renameCreation) {
        await files.renameCreation(draftPath, path);
        onCreated(path, 'New name saved on this device. Waiting to sync.');
      } else {
        const saved = await createNamedChecklist(files, name, items, new Set(known), asTemplate, offline);
        onCreated(saved, offline ? 'Saved on this device. Waiting to sync.' : checklistSavedNameNotice(saved, path, kind));
      }
    }
    catch (error) { setProblem(error instanceof Error ? error.message : `The ${kind} could not be created. Try again.`); }
    finally { saving.current = false; setBusy(false); }
  }

  return <dialog ref={dialog} className="compact-dialog checklist-dialog" aria-labelledby="new-checklist-title"
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!saving.current) onCancel(); }}>
    <form className="editor checklist-dialog-form" noValidate onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <h2 id="new-checklist-title">{draftPath ? 'Choose a new name' : asTemplate ? 'New template' : 'New checklist'}</h2>
      {draftPath && <p className="quiet-text">WebDAV could not confirm this draft at {checklistName(draftPath)}.txt. Choose a new name to save your copy.</p>}
      <div className="checklist-form-fields">
        <label>Name
          <input ref={field} autoFocus required value={name} readOnly={busy}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? 'new-checklist-name-error' : showFilename ? 'new-checklist-filename' : undefined}
            onChange={(event) => { setName(event.currentTarget.value); setNameError(''); }} />
        </label>
        {nameError && <p className="field-error" id="new-checklist-name-error" role="alert">{nameError}</p>}
        <ChecklistNameHint id="new-checklist-filename" name={name} path={showFilename && !nameError ? path : undefined} kind={kind} />
        {asTemplate && !draftPath && <>
          <label>Items
            <textarea rows={4} value={items} readOnly={busy} aria-describedby="new-checklist-items-help"
              onChange={(event) => setItems(event.currentTarget.value)} />
          </label>
          <small className="quiet-text" id="new-checklist-items-help">One item per line. Blank lines add visual spacing.</small>
        </>}
      </div>
      <footer>
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="record-controls">
          <button type="button" className="text-button" data-android-back disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : draftPath ? 'Save new name' : `Create ${kind}`}</button>
        </div>
      </footer>
    </form>
  </dialog>;
}

export function ChecklistItemDialog({ trigger, correction, blocked, onCancel, onSave }: {
  trigger: HTMLElement;
  correction?: string;
  blocked?: string;
  onCancel: () => void;
  onSave: (item: string) => Promise<void>;
}) {
  const dialog = useModalDialog(trigger);
  const saving = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const [item, setItem] = useState(correction ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const validation = item.trim() ? uncheckedItemProblem(item) : undefined;
  const title = correction === undefined ? 'New item' : 'Uncheck item';
  const action = correction === undefined ? 'Add item' : 'Save unchecked item';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || blocked || !item.trim()) return;
    if (validation) {
      field.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    setProblem('');
    try { await onSave(item); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The item could not be saved. Try again.'); }
    finally { saving.current = false; setBusy(false); }
  }

  return <dialog ref={dialog} className="compact-dialog checklist-dialog" aria-labelledby="checklist-item-title"
    onCancel={(event) => { event.preventDefault(); if (!saving.current) onCancel(); }}>
    <form className="editor checklist-dialog-form" onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <h2 id="checklist-item-title">{title}</h2>
      <div className="checklist-form-fields">
        <label>Item<input ref={field} autoFocus required readOnly={busy} value={item}
          aria-invalid={!!validation || undefined} aria-describedby={validation ? 'checklist-item-problem' : undefined}
          onChange={(event) => setItem(event.currentTarget.value)} /></label>
        {validation && <p id="checklist-item-problem" className="error" role="alert">{validation}</p>}
      </div>
      <footer>
        {blocked && <p className="error" role="alert">{blocked}</p>}
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="record-controls">
          <button type="button" className="text-button" data-android-back disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={!item.trim() || busy || !!blocked}>{busy ? 'Saving…' : action}</button>
        </div>
      </footer>
    </form>
  </dialog>;
}

export function DeleteChecklistDialog({ files, path, trigger, fallback, onCancel, onDeleted }: {
  files: ChecklistFiles;
  path: string;
  trigger: HTMLElement;
  fallback: HTMLElement | null;
  onCancel: () => void;
  onDeleted: (outcome: 'deleted' | 'queued') => void;
}) {
  const dialog = useModalDialog(trigger, fallback);
  const deleting = useRef(false);
  const [version, setVersion] = useState<ChecklistDeletion | null>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const asTemplate = isTemplatePath(path);
  const kind = asTemplate ? 'template' : 'checklist';

  useEffect(() => {
    let active = true;
    void checklistVersion(files, path).then((result) => { if (active) setVersion(result); })
      .catch((error) => { if (active) setProblem(error instanceof Error ? error.message : 'The file could not be read.'); });
    return () => { active = false; };
  }, [files, path]);

  async function remove() {
    if (version === undefined || deleting.current) return;
    deleting.current = true;
    setBusy(true);
    setProblem('');
    try {
      const outcome = version === null ? 'deleted' : await deleteChecklist(files, path, version);
      if (outcome !== 'changed') onDeleted(outcome);
      else {
        setVersion(undefined);
        setProblem('This file changed. Close this dialog and reopen Delete to try again.');
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The file could not be deleted. Try again.');
    } finally { deleting.current = false; setBusy(false); }
  }

  return <dialog ref={dialog} className="destructive-dialog" aria-labelledby="delete-checklist-title"
    aria-describedby="delete-checklist-description" aria-busy={busy}
    onCancel={(event) => { event.preventDefault(); if (!deleting.current) onCancel(); }}>
    <h2 id="delete-checklist-title">Delete {kind}?</h2>
    <p id="delete-checklist-description">
      <strong>{checklistName(path)}</strong><br />
      {asTemplate ? 'Any checklists made from this template will still be available.'
        : 'Links from tasks or projects will open a missing checklist.'}
    </p>
    {problem && <p className="error" role="alert">{problem}</p>}
    {version === undefined && !problem && <p role="status">Reading file…</p>}
    {version === null && <p role="status">This {kind} has already been removed.</p>}
    {version?.cached && <p role="status">Deletion will sync after WebDAV reconnects if this version is still current.</p>}
    {version?.text && <details className="checklist-preview">
      <summary>Review file contents</summary>
      <pre>{version.text}</pre>
    </details>}
    <div className="record-controls">
      {version !== null && <button type="button" className="text-button" data-android-back autoFocus disabled={busy} onClick={onCancel}>Cancel</button>}
      <button type="button" className={version === null ? 'primary' : 'primary danger-button'}
        data-android-back={version === null ? true : undefined} disabled={busy || version === undefined} onClick={() => void remove()}>
        {version === null ? 'Done' : busy ? 'Saving…' : version?.cached ? 'Queue deletion' : `Delete ${kind}`}
      </button>
    </div>
  </dialog>;
}
