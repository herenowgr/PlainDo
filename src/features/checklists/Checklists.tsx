// SPDX-License-Identifier: MIT
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, ClipboardList, Ellipsis, Plus } from 'lucide-react';
import {
  createFromTemplate, createWeeklyReviewChecklist, discardChecklistChanges, listChecklists, provisionWeeklyReviewTemplate,
  readChecklist, samplePath, sampleTemplatePath,
} from '../../application/checklists.ts';
import { BackButton } from '../../design/BackButton.tsx';
import type { ChecklistDirectoryState, ChecklistFiles, ChecklistIndex } from '../../application/checklists.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { availableChecklistPath, checklistName, checklistItems, isTemplatePath, weeklyReviewTemplate } from '@plaindo/gtdtxt-core/models/checklists';
import { ChecklistNameHint, DeleteChecklistDialog, NewChecklistDialog, checklistSavedNameNotice } from './ChecklistDialogs.tsx';
import { useModalDialog } from '../useModalDialog.ts';
import './checklists.css';

/** Checklist files of the current storage, and how to open one in the checklist screen. */
export function useChecklistProgress(collection: string) {
  const [known, setKnown] = useState(() => ({ collection, counts: new Map<string, string>() }));
  const remember = useCallback((path: string, value?: string) => {
    setKnown(previous => {
      const current = previous.collection === collection ? previous.counts : undefined;
      if (current?.get(path) === value) return previous;
      const counts = new Map(current);
      if (value) counts.set(path, value);
      else counts.delete(path);
      return { collection, counts };
    });
  }, [collection]);
  return { remember, counts: known.collection === collection ? known.counts : undefined };
}

export const ChecklistsContext = createContext<{ progress: ReturnType<typeof useChecklistProgress>; files: ChecklistFiles; open: (path: string, row?: LocatedRecord) => void } | null>(null);

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The checklists could not be opened. Try again.';
}

/** Loads the checklists and templates; `reload` reads the folders again. */
export function useChecklistIndex(files: ChecklistFiles, installWeeklyReview = false) {
  const [index, setIndex] = useState<ChecklistIndex>();
  const [checklists, setChecklists] = useState<string[]>();
  const [checklistState, setChecklistState] = useState<ChecklistDirectoryState>('fresh');
  const [error, setError] = useState('');
  const [templateError, setTemplateError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    setTemplateError('');
    void listChecklists(files, installWeeklyReview ? (paths, state) => {
      if (active) { setChecklists(paths); setChecklistState(state); }
    } : undefined).then(async (result) => {
      if (!active) return;
      setIndex(result);
      if (installWeeklyReview) {
        try {
          const provisioning = provisionWeeklyReviewTemplate(files, result);
          if (provisioning && await provisioning && active) setIndex((current) => current && {
            ...current, templates: [...new Set([sampleTemplatePath, ...current.templates])],
          });
        } catch (failure) { if (active) setTemplateError(errorText(failure)); }
      }
    })
      .catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [files, attempt, installWeeklyReview]);
  return { index, setIndex, checklists, setChecklists, checklistState, error, templateError, reload: useCallback(() => setAttempt((value) => value + 1), []) };
}

function TemplatePreview({ files, template, expanded = false, builtIn = false }: {
  files: ChecklistFiles; template: string; expanded?: boolean; builtIn?: boolean;
}) {
  const [items, setItems] = useState<string[]>();
  const [cached, setCached] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    void readChecklist(files, template).then((result) => {
      if (!active) return;
      const source = result?.text ?? (builtIn ? weeklyReviewTemplate : undefined);
      setCached(!!result?.cached);
      if (source !== undefined) setItems(checklistItems(source).map(({ text }) => text));
      else setProblem('This template is missing.');
    }).catch((failure) => { if (active) setProblem(errorText(failure)); });
    return () => { active = false; };
  }, [builtIn, files, template]);
  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!items) return <small role="status">Loading template…</small>;
  if (!items.length) return <p className="quiet-text">This template has no items yet.</p>;
  const list = <ul>{items.map((text, position) => <li key={position}>{text}</li>)}</ul>;
  const cacheNotice = cached && <p role="status">Showing the last synced template.</p>;
  if (expanded) return <div className="checklist-preview">{cacheNotice}{list}</div>;
  return <details className="checklist-preview">
    <summary>{items.length === 1 ? '1 item' : `${items.length} items`}</summary>
    {cacheNotice}{list}
  </details>;
}

/** Names a copy of a template and creates it. The copy never replaces an existing file. */
export function TemplateCopy({ files, template, known, offline = false, onCreated, onCancel }: {
  files: ChecklistFiles;
  template: string;
  known: readonly string[];
  offline?: boolean;
  onCreated: (path: string, notice?: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(() => checklistName(template));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const path = availableChecklistPath(name, new Set(known));
  async function create() {
    if (saving.current) return;
    if (!path) {
      setError('Enter a name for the checklist.');
      field.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await createFromTemplate(files, template, name, new Set(known), offline);
      onCreated(saved, offline ? 'Saved on this device. Waiting to sync.' : checklistSavedNameNotice(saved, path, 'checklist'));
    }
    catch (failure) { setError(errorText(failure)); }
    finally { saving.current = false; setBusy(false); }
  }
  // Not a <form>: this panel also sits inside the record editor's form, and forms cannot nest.
  return <div role="group" aria-labelledby="template-copy-title" className="editor template-copy" aria-busy={busy}>
    <h3 id="template-copy-title">New checklist from {checklistName(template)}</h3>
    <TemplatePreview files={files} template={template} />
    <label>Name<input ref={field} value={name} autoFocus readOnly={busy} aria-invalid={!!error && !path || undefined}
      aria-describedby={error && !path ? 'template-copy-error' : 'template-copy-filename'}
      onChange={(event) => setName(event.currentTarget.value)}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void create(); } }} /></label>
    {error && <p id="template-copy-error" className="error" role="alert">{error}</p>}
    <ChecklistNameHint id="template-copy-filename" name={name} path={path} kind="checklist" />
    <div className="record-controls">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={onCancel}>Back</button>
      <button type="button" className="primary" disabled={busy} onClick={() => void create()}>{busy ? 'Creating…' : 'Create checklist'}</button>
    </div>
  </div>;
}

type ChecklistChoice = 'choose-checklist' | 'manage-templates';
type ChecklistAction = { trigger: HTMLElement; returnTo?: ChecklistChoice } & (
  | { kind: ChecklistChoice }
  | { kind: 'new'; asTemplate: boolean }
  | { kind: 'preview' | 'copy' | 'delete' | 'rename-draft'; path: string }
);

export function DirectoryNotice({ name, state, retry }: {
  name: 'checklists' | 'templates'; state: ChecklistDirectoryState; retry: () => void;
}) {
  if (state === 'fresh') return null;
  return <div>
    <p role="status" className="checklist-warning">{state === 'cached' ? `Showing the last synced ${name}.` : `Connect to WebDAV to check for ${name}.`}</p>
    <button type="button" className="text-button" aria-label={`Retry loading ${name}`} onClick={retry}>Retry</button>
  </div>;
}

function ChecklistSection({ asTemplate, paths, busy, onOpen, onAction, actionsAvailable = true, pendingCreations, pendingDeletions, cancelDeletion }: {
  asTemplate: boolean;
  paths: readonly string[];
  busy: boolean;
  actionsAvailable?: boolean;
  pendingCreations?: ChecklistFiles['pendingCreations'];
  pendingDeletions?: readonly string[];
  cancelDeletion?: (path: string) => void;
  onOpen?: (path: string) => void;
  onAction: (action: ChecklistAction) => void;
}) {
  return <div className="checklist-group">
    {paths.length ? <ul className="records">
      {paths.map((path) => {
        const standard = asTemplate && path === sampleTemplatePath;
        const name = standard ? 'Weekly Review' : checklistName(path);
        const deleting = pendingDeletions?.includes(path);
        const draft = pendingCreations?.find((entry) => entry.path === path);
        return <li key={path} className="checklist-row">
          <button type="button" className="list-link" disabled={busy}
            aria-label={asTemplate ? `View template ${name}` : undefined}
            onClick={(event) => asTemplate ? onAction({ kind: 'preview', path, trigger: event.currentTarget }) : onOpen?.(path)}>
            <span className="list-name checklist-row-name">{name}{deleting && <small className="quiet-text">Deletion pending</small>}
              {draft && <small className="quiet-text">{draft.conflict ? 'Choose a new name' : 'Creation pending'}</small>}</span>
            <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
          </button>
          {deleting && cancelDeletion && <button type="button" className="text-button" disabled={busy}
            aria-label={`Cancel pending deletion of ${name}`} onClick={() => cancelDeletion(path)}>Cancel deletion</button>}
          {draft?.conflict && <button type="button" className="text-button" disabled={busy}
            aria-label={`Rename pending ${asTemplate ? 'template' : 'checklist'} ${name}`}
            onClick={(event) => onAction({ kind: 'rename-draft', path, trigger: event.currentTarget })}>Rename draft</button>}
          {!draft && !deleting && !standard && actionsAvailable && <details className="row-menu">
            <summary aria-label={`More actions for ${asTemplate ? 'template' : 'checklist'} ${name}`}>
              <Ellipsis aria-hidden size="1.25em" />
            </summary>
            <div className="row-menu-content">
              <button type="button" className="text-button destructive-action" disabled={busy} onClick={(event) => {
                const menu = event.currentTarget.closest('details')!;
                menu.open = false;
                onAction({ kind: 'delete', path, trigger: menu.querySelector('summary')! });
              }}>Delete {asTemplate ? 'template' : 'checklist'}</button>
            </div>
          </details>}
        </li>;
      })}
    </ul> : <p className="quiet-text checklist-empty">{asTemplate ? 'No templates yet.' : 'No checklists yet.'}</p>}
  </div>;
}

function ViewTemplateDialog({ files, path, trigger, onClose }: {
  files: ChecklistFiles;
  path: string;
  trigger: HTMLElement;
  onClose: () => void;
}) {
  const dialog = useModalDialog(trigger);
  return <dialog ref={dialog} className="compact-dialog" aria-labelledby="view-checklist-template"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <h2 id="view-checklist-template">{path === sampleTemplatePath ? 'Weekly Review' : checklistName(path)}</h2>
    <TemplatePreview files={files} template={path} expanded builtIn={path === sampleTemplatePath} />
    <div className="record-controls checklist-dialog-actions">
      <button type="button" className="text-button" data-android-back onClick={onClose}>Close</button>
    </div>
  </dialog>;
}

function ChecklistChoiceDialog({ title, trigger, onBack, backLabel, busy = false, primaryAction, children }: {
  title: string;
  trigger: HTMLElement;
  onBack: () => void;
  backLabel: string;
  busy?: boolean;
  primaryAction?: ReactNode;
  children: ReactNode;
}) {
  const dialog = useModalDialog(trigger);
  return <dialog ref={dialog} className="compact-dialog checklist-choice-dialog" aria-labelledby="checklist-choice-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onBack(); }}>
    <h2 id="checklist-choice-title">{title}</h2>
    {children}
    <div className="record-controls checklist-dialog-actions">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={onBack}>{backLabel}</button>
      {primaryAction}
    </div>
  </dialog>;
}

function CopyChecklistDialog({ files, path, known, offline, trigger, onCancel, onCreated }: {
  files: ChecklistFiles;
  path: string;
  known: readonly string[];
  offline: boolean;
  trigger: HTMLElement;
  onCancel: () => void;
  onCreated: (path: string, notice?: string) => void;
}) {
  const dialog = useModalDialog(trigger);
  return <dialog ref={dialog} className="compact-dialog checklist-copy-dialog" aria-labelledby="template-copy-title"
    onCancel={(event) => {
      event.preventDefault();
      dialog.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click();
    }}>
    <TemplateCopy files={files} template={path} known={known} offline={offline} onCancel={onCancel} onCreated={onCreated} />
  </dialog>;
}

export function ChecklistsScreen({ files, footer, onOpen, onBack, backLabel = 'Home', reviewAction, reviewProgress }: {
  files: ChecklistFiles;
  footer: HTMLElement | null;
  onOpen: (path: string, notice?: string) => void;
  onBack: () => void;
  backLabel?: string;
  reviewAction?: ReactNode;
  reviewProgress?: { checked: number; total: number };
}) {
  const { index, setIndex, checklists, setChecklists, checklistState, error, templateError, reload } = useChecklistIndex(files, true);
  const templateState = index?.state?.templates ?? 'fresh';
  const drafts = files.pendingCreations ?? [];
  const draftPaths = new Set(drafts.map(({ path }) => path));
  const paths = checklists || index
    ? [...new Set([...(index?.checklists ?? checklists ?? []), ...[...draftPaths].filter((path) => !isTemplatePath(path))])] : undefined;
  const templates = [...new Set([...(index?.templates ?? []), ...[...draftPaths].filter(isTemplatePath)])];
  const canCreate = !!index && !error && (checklistState === 'fresh' || checklistState === 'cached' && !!files.queueCreate);
  const canCreateTemplate = templateState === 'fresh' || templateState === 'cached' && !!files.queueCreate;
  const [action, setAction] = useState<ChecklistAction>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  async function createWeeklyReview() {
    if (!index || busy) return;
    setBusy(true);
    setProblem('');
    try {
      const path = await createWeeklyReviewChecklist(files, { ...index, checklists: paths ?? index.checklists }, checklistState === 'cached');
      created(path, path === samplePath ? undefined : `Created a new copy as ${checklistName(path)}.txt.`);
    }
    catch (failure) { setProblem(errorText(failure)); }
    finally { setBusy(false); }
  }
  function openAction(next: ChecklistAction) {
    setNotice('');
    setAction(next);
  }
  const closeAction = () => {
    setProblem('');
    setAction(action?.returnTo ? { kind: action.returnTo, trigger: action.trigger } : undefined);
  };
  function created(path: string, nameNotice?: string, pending = false) {
    if (!isTemplatePath(path)) { setAction(undefined); onOpen(path, nameNotice); return; }
    closeAction();
    if (!pending) setIndex((current) => current && {
      ...current, templates: [...new Set([...current.templates, path])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    });
    setNotice(nameNotice ?? `Template ${checklistName(path)} created.`);
  }
  const progress = useContext(ChecklistsContext)?.progress;
  function deleted(path: string, outcome: 'deleted' | 'queued') {
    progress?.remember(path);
    if (outcome === 'queued') {
      closeAction();
      setNotice('Deletion saved on this device. Waiting to sync.');
      return;
    }
    const asTemplate = isTemplatePath(path);
    const group = asTemplate ? 'templates' : 'checklists';
    if (!asTemplate) setChecklists((current) => current?.filter((file) => file !== path));
    setIndex((current) => current && { ...current, [group]: current[group].filter((file) => file !== path) });
    closeAction();
    setNotice(`${asTemplate ? 'Template' : 'Checklist'} ${checklistName(path)} deleted.`);
  }
  async function cancelDeletion(path: string) {
    if (!files.discardChecks || busy) return;
    setBusy(true);
    setProblem('');
    try { await discardChecklistChanges(files, path); }
    catch (failure) { setProblem(errorText(failure)); }
    finally { setBusy(false); }
  }
  const templatesButton = <button type="button" className="text-button" disabled={!index || busy || !!error}
    onClick={(event) => openAction({ kind: 'manage-templates', trigger: event.currentTarget })}>Templates</button>;
  const reviewPath = reviewAction && paths?.includes(samplePath) ? samplePath : undefined;
  const otherPaths = reviewPath ? paths?.filter((path) => path !== reviewPath) : paths;
  const showPaths = (entries: readonly string[]) => <ChecklistSection asTemplate={false} paths={entries} busy={busy}
    actionsAvailable={checklistState === 'fresh' || checklistState === 'cached' && !!files.queueDelete}
    pendingCreations={drafts} pendingDeletions={files.pendingDeletions}
    cancelDeletion={(path) => void cancelDeletion(path)} onOpen={onOpen} onAction={openAction} />;
  return <section className="checklists-screen" aria-labelledby="checklists-heading">
    <header className="page-header">
      <div className="title-row">
        <BackButton data-android-back disabled={busy} onClick={onBack}>{backLabel}</BackButton>
        {!reviewAction && templatesButton}
      </div>
      <h1 id="checklists-heading" ref={heading} tabIndex={-1}>Checklists</h1>
    </header>
    {error && <div><p className="error" role="alert">{error}</p>
      <button type="button" className="text-button" onClick={reload}>Retry</button></div>}
    {!action && problem && <p className="error" role="alert">{problem}</p>}
    {!paths && !error && <p role="status">Opening checklists…</p>}
    {!action && notice && <p className="quiet-text" role="status">{notice}</p>}
    {paths && <DirectoryNotice name="checklists" state={checklistState} retry={reload} />}
    {footer && createPortal(<button type="button" className="primary capture-button" disabled={!canCreate || busy}
      onClick={(event) => openAction({ kind: 'choose-checklist', trigger: event.currentTarget })}>
      <Plus aria-hidden size="1.125em" /> New checklist
    </button>, footer)}
    {reviewAction && <section className="checklists-review" aria-labelledby="checklists-review-heading">
      <div className="checklists-review-entry">
        <div>
          <h2 id="checklists-review-heading">Weekly Review</h2>
          {reviewProgress && <p className="quiet-text" role="status">{reviewProgress.checked} of {reviewProgress.total} checked</p>}
        </div>
        {reviewAction}
      </div>
      {reviewPath && showPaths([reviewPath])}
    </section>}
    {otherPaths && (otherPaths.length > 0 || !reviewPath && checklistState === 'fresh') && showPaths(otherPaths)}
    {reviewAction && <div className="checklists-templates-action">{templatesButton}</div>}
    {index && <>
      {action?.kind === 'choose-checklist' && <ChecklistChoiceDialog key="choose-checklist" title="New checklist"
        trigger={action.trigger} onBack={closeAction} backLabel="Cancel" busy={busy}>
        <button type="button" className="list-link checklist-blank-option" disabled={busy} onClick={() =>
          setAction({ kind: 'new', asTemplate: false, trigger: action.trigger, returnTo: 'choose-checklist' })}>
          <span className="list-name"><ClipboardList aria-hidden size="1.125em" /> Blank checklist</span>
          <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
        </button>
        <section className="checklist-template-options" aria-labelledby="checklists-from-template">
          <h3 id="checklists-from-template">From a template</h3>
          <DirectoryNotice name="templates" state={templateState} retry={reload} />
          <ul className="records">
            <li><button type="button" className="list-link" disabled={busy || templateState === 'unavailable' || draftPaths.has(sampleTemplatePath)} onClick={() => void createWeeklyReview()}>
              <span className="list-name">Weekly Review</span>
              <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
            </button></li>
            {index.templates.filter((path) => path !== sampleTemplatePath && !draftPaths.has(path) && !files.pendingDeletions?.includes(path)).map((path) => <li key={path}>
              <button type="button" className="list-link" disabled={busy || templateState === 'unavailable'} aria-label={`Create checklist from ${checklistName(path)}`}
                onClick={() => setAction({ kind: 'copy', path, trigger: action.trigger, returnTo: 'choose-checklist' })}>
                <span className="list-name">{checklistName(path)}</span>
                <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
              </button>
            </li>)}
          </ul>
          {busy && <p role="status">Creating checklist…</p>}
          {problem && <p className="error" role="alert">{problem}</p>}
        </section>
      </ChecklistChoiceDialog>}
      {action?.kind === 'manage-templates' && <ChecklistChoiceDialog key="manage-templates" title="Templates"
        trigger={action.trigger} onBack={closeAction} backLabel="Close" primaryAction={<button type="button" className="primary" disabled={!canCreateTemplate} onClick={() =>
          setAction({ kind: 'new', asTemplate: true, trigger: action.trigger, returnTo: 'manage-templates' })}>New template</button>}>
        {notice && <p className="quiet-text" role="status">{notice}</p>}
        {templateError && <div>
          <p className="error" role="alert">{templateError}</p>
          <button type="button" className="text-button" onClick={reload}>Retry</button>
        </div>}
        <DirectoryNotice name="templates" state={templateState} retry={reload} />
        {problem && <p className="error" role="alert">{problem}</p>}
        {(templateState === 'fresh' || templates.length > 0) && <ChecklistSection asTemplate busy={busy}
          actionsAvailable={templateState === 'fresh' || templateState === 'cached' && !!files.queueDelete}
          pendingCreations={drafts}
          pendingDeletions={files.pendingDeletions} cancelDeletion={(path) => void cancelDeletion(path)}
          paths={templateState === 'fresh' ? [sampleTemplatePath, ...templates.filter((path) => path !== sampleTemplatePath)] : templates}
          onAction={(next) => setAction({ ...next, trigger: action.trigger, returnTo: 'manage-templates' })} />}
      </ChecklistChoiceDialog>}
      {action?.kind === 'new' && <NewChecklistDialog files={files} asTemplate={action.asTemplate} trigger={action.trigger}
        offline={(action.asTemplate ? templateState : checklistState) === 'cached'}
        known={action.asTemplate ? templates : paths ?? []} onCancel={closeAction}
        onCreated={(path, message) => created(path, message, (action.asTemplate ? templateState : checklistState) === 'cached')} />}
      {action?.kind === 'rename-draft' && <NewChecklistDialog files={files} asTemplate={isTemplatePath(action.path)} trigger={action.trigger}
        draftPath={action.path} known={isTemplatePath(action.path) ? templates : paths ?? []}
        onCancel={closeAction} onCreated={(path, message) => created(path, message, true)} />}
      {action?.kind === 'preview' && <ViewTemplateDialog files={files} path={action.path} trigger={action.trigger} onClose={closeAction} />}
      {action?.kind === 'copy' && <CopyChecklistDialog files={files} path={action.path} known={paths ?? []} offline={checklistState === 'cached'}
        trigger={action.trigger} onCancel={closeAction} onCreated={created} />}
    </>}
    {action?.kind === 'delete' && <DeleteChecklistDialog files={files} path={action.path} trigger={action.trigger}
      fallback={heading.current} onCancel={closeAction} onDeleted={(outcome) => deleted(action.path, outcome)} />}
  </section>;
}

export { ChecklistScreen } from './ChecklistScreen.tsx';
export { ChecklistLinkControl } from './ChecklistLinkControl.tsx';
