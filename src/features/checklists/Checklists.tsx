// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronRight, ClipboardList, Ellipsis, Files, Link2, Plus } from 'lucide-react';
import {
  checkItem, createFromTemplate, createMissingChecklist, createWeeklyReviewChecklist, ensureWeeklyReviewTemplate, listChecklists, readChecklist,
  samplePath, sampleTemplatePath, uncheckEverything,
} from '../../application/checklists.ts';
import type { ChecklistFiles, ChecklistIndex, ChecklistResult, ChecklistText } from '../../application/checklists.ts';
import { prepareWeeklyChecklist } from '../../application/weeklyReview.ts';
import { checkReviewItem, prepareReviewSession, weeklyReviewDestination, weeklyReviewGroupLabels } from '../../application/weeklyReviewSession.ts';
import type { ReviewDestination, ReviewSession } from '../../application/weeklyReviewSession.ts';
import type { ReviewStep } from '../../platform/reviewPosition.ts';
import type { weeklyReview } from '../../core/models/weeklyReview.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { availableChecklistPath, checklistEntries, checklistName, checklistItems, isTemplatePath, setChecked, uncheckAll, weeklyReviewTemplate } from '../../core/models/checklists.ts';
import { AddChecklistItemDialog, ChecklistNameHint, DeleteChecklistDialog, NewChecklistDialog, checklistSavedNameNotice } from './ChecklistDialogs.tsx';
import { useModalDialog } from '../useModalDialog.ts';
import './checklists.css';

/** Checklist files of the current storage, and how to open one in the checklist screen. */
export const ChecklistsContext = createContext<{ files: ChecklistFiles; open: (path: string, row?: LocatedRecord) => void } | null>(null);

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The checklists could not be opened. Try again.';
}

/** Loads the checklists and templates; `reload` reads the folders again. */
export function useChecklistIndex(files: ChecklistFiles, installWeeklyReview = false) {
  const [index, setIndex] = useState<ChecklistIndex>();
  const [checklists, setChecklists] = useState<string[]>();
  const [error, setError] = useState('');
  const [templateError, setTemplateError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    setTemplateError('');
    void listChecklists(files, installWeeklyReview ? (paths) => { if (active) setChecklists(paths); } : undefined).then(async (result) => {
      if (!active) return;
      setIndex(result);
      if (installWeeklyReview && !result.templates.includes(sampleTemplatePath)) {
        try {
          await ensureWeeklyReviewTemplate(files);
          if (active) setIndex((current) => current && {
            ...current, templates: [...new Set([sampleTemplatePath, ...current.templates])],
          });
        } catch (failure) { if (active) setTemplateError(errorText(failure)); }
      }
    })
      .catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [files, attempt, installWeeklyReview]);
  return { index, setIndex, checklists, setChecklists, error, templateError, reload: useCallback(() => setAttempt((value) => value + 1), []) };
}

function TemplatePreview({ files, template, expanded = false, builtIn = false }: {
  files: ChecklistFiles; template: string; expanded?: boolean; builtIn?: boolean;
}) {
  const [items, setItems] = useState<string[]>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    void readChecklist(files, template).then((result) => {
      if (!active) return;
      const source = result?.text ?? (builtIn ? weeklyReviewTemplate : undefined);
      if (source !== undefined) setItems(checklistItems(source).map(({ text }) => text));
      else setProblem('This template is missing.');
    }).catch((failure) => { if (active) setProblem(errorText(failure)); });
    return () => { active = false; };
  }, [builtIn, files, template]);
  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!items) return <small role="status">Loading template…</small>;
  if (!items.length) return <p className="quiet-text">This template has no items yet.</p>;
  const list = <ul>{items.map((text, position) => <li key={position}>{text}</li>)}</ul>;
  if (expanded) return <div className="checklist-preview">{list}</div>;
  return <details className="checklist-preview">
    <summary>{items.length === 1 ? '1 item' : `${items.length} items`}</summary>
    {list}
  </details>;
}

/** Names a copy of a template and creates it. The copy never replaces an existing file. */
function TemplateCopy({ files, template, known, onCreated, onCancel }: {
  files: ChecklistFiles;
  template: string;
  known: readonly string[];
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
      const saved = await createFromTemplate(files, template, name, new Set(known));
      onCreated(saved, checklistSavedNameNotice(saved, path, 'checklist'));
    }
    catch (failure) { setError(errorText(failure)); }
    finally { saving.current = false; setBusy(false); }
  }
  // Not a <form>: this panel also sits inside the record editor's form, and forms cannot nest.
  return <div role="group" aria-labelledby="template-copy-title" className="editor template-copy" aria-busy={busy}>
    <h3 id="template-copy-title">New checklist from {checklistName(template)}</h3>
    <TemplatePreview files={files} template={template} />
    <label>Name<input ref={field} value={name} autoFocus readOnly={busy} aria-invalid={!!error || undefined}
      aria-describedby={error ? 'template-copy-error' : 'template-copy-filename'}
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
  | { kind: 'preview' | 'copy' | 'delete'; path: string }
);

function ChecklistSection({ asTemplate, paths, busy, onOpen, onAction, actionsAvailable = true }: {
  asTemplate: boolean;
  paths: readonly string[];
  busy: boolean;
  actionsAvailable?: boolean;
  onOpen?: (path: string) => void;
  onAction: (action: ChecklistAction) => void;
}) {
  return <div className="checklist-group">
    {paths.length ? <ul className="records">
      {paths.map((path) => {
        const standard = asTemplate && path === sampleTemplatePath;
        const name = standard ? 'Weekly Review' : checklistName(path);
        return <li key={path} className="checklist-row">
          <button type="button" className="list-link" disabled={busy}
            aria-label={asTemplate ? `View template ${name}` : undefined}
            onClick={(event) => asTemplate ? onAction({ kind: 'preview', path, trigger: event.currentTarget }) : onOpen?.(path)}>
            <span className="list-name">{name}</span>
            <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
          </button>
          {!standard && actionsAvailable && <details className="row-menu">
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

function CopyChecklistDialog({ files, path, known, trigger, onCancel, onCreated }: {
  files: ChecklistFiles;
  path: string;
  known: readonly string[];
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
    <TemplateCopy files={files} template={path} known={known} onCancel={onCancel} onCreated={onCreated} />
  </dialog>;
}

export function ChecklistsScreen({ files, footer, onOpen, onBack, backLabel = 'Home', reviewAction }: {
  files: ChecklistFiles;
  footer: HTMLElement | null;
  onOpen: (path: string, notice?: string) => void;
  onBack: () => void;
  backLabel?: string;
  reviewAction?: ReactNode;
}) {
  const { index, setIndex, checklists, setChecklists, error, templateError, reload } = useChecklistIndex(files, true);
  const paths = index?.checklists ?? checklists;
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
      const path = await createWeeklyReviewChecklist(files, index);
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
  function created(path: string, nameNotice?: string) {
    if (!isTemplatePath(path)) { setAction(undefined); onOpen(path, nameNotice); return; }
    closeAction();
    setIndex((current) => current && {
      ...current, templates: [...new Set([...current.templates, path])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    });
    setNotice(nameNotice ?? `Template ${checklistName(path)} created.`);
  }
  function deleted(path: string) {
    const asTemplate = isTemplatePath(path);
    const group = asTemplate ? 'templates' : 'checklists';
    if (!asTemplate) setChecklists((current) => current?.filter((file) => file !== path));
    setIndex((current) => current && { ...current, [group]: current[group].filter((file) => file !== path) });
    closeAction();
    setNotice(`${asTemplate ? 'Template' : 'Checklist'} ${checklistName(path)} deleted.`);
  }
  return <section className="checklists-screen" aria-labelledby="checklists-heading">
    <header className="page-header">
      <div className="title-row">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={onBack}><ArrowLeft aria-hidden size="1.125em" /> {backLabel}</button>
        <button type="button" className="text-button" disabled={!index || busy || !!error}
          onClick={(event) => openAction({ kind: 'manage-templates', trigger: event.currentTarget })}>Templates</button>
      </div>
      <h1 id="checklists-heading" ref={heading} tabIndex={-1}>Checklists</h1>
    </header>
    {error && <div><p className="error" role="alert">{error}</p>
      <button type="button" className="text-button" onClick={reload}>Retry</button></div>}
    {!paths && !error && <p role="status">Opening checklists…</p>}
    {!action && notice && <p className="quiet-text" role="status">{notice}</p>}
    {footer && createPortal(<button type="button" className="primary capture-button" disabled={!index || busy || !!error}
      onClick={(event) => openAction({ kind: 'choose-checklist', trigger: event.currentTarget })}>
      <Plus aria-hidden size="1.125em" /> New checklist
    </button>, footer)}
    {paths && <ChecklistSection asTemplate={false} paths={paths} busy={busy} actionsAvailable={!!index && !error}
      onOpen={onOpen} onAction={openAction} />}
    {reviewAction}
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
          <ul className="records">
            <li><button type="button" className="list-link" disabled={busy} onClick={() => void createWeeklyReview()}>
              <span className="list-name">Weekly Review</span>
              <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
            </button></li>
            {index.templates.filter((path) => path !== sampleTemplatePath).map((path) => <li key={path}>
              <button type="button" className="list-link" disabled={busy} aria-label={`Create checklist from ${checklistName(path)}`}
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
        trigger={action.trigger} onBack={closeAction} backLabel="Close" primaryAction={<button type="button" className="primary" onClick={() =>
          setAction({ kind: 'new', asTemplate: true, trigger: action.trigger, returnTo: 'manage-templates' })}>New template</button>}>
        {notice && <p className="quiet-text" role="status">{notice}</p>}
        {templateError && <div>
          <p className="error" role="alert">{templateError}</p>
          <button type="button" className="text-button" onClick={reload}>Retry</button>
        </div>}
        <ChecklistSection asTemplate paths={[sampleTemplatePath, ...index.templates.filter((path) => path !== sampleTemplatePath)]} busy={false}
          onAction={(next) => setAction({ ...next, trigger: action.trigger, returnTo: 'manage-templates' })} />
      </ChecklistChoiceDialog>}
      {action?.kind === 'new' && <NewChecklistDialog files={files} asTemplate={action.asTemplate} trigger={action.trigger}
        known={action.asTemplate ? index.templates : index.checklists} onCancel={closeAction} onCreated={created} />}
      {action?.kind === 'preview' && <ViewTemplateDialog files={files} path={action.path} trigger={action.trigger} onClose={closeAction} />}
      {action?.kind === 'copy' && <CopyChecklistDialog files={files} path={action.path} known={index.checklists}
        trigger={action.trigger} onCancel={closeAction} onCreated={created} />}
    </>}
    {action?.kind === 'delete' && <DeleteChecklistDialog files={files} path={action.path} trigger={action.trigger}
      fallback={heading.current} onCancel={closeAction} onDeleted={() => deleted(action.path)} />}
  </section>;
}

export function ChecklistScreen({ files, path, footer, backLabel, onBack, review, structured, initialNotice = '', desktopPanel }: {
  files: ChecklistFiles;
  path: string;
  footer: HTMLElement | null;
  backLabel: string;
  onBack: () => void;
  review?: ReturnType<typeof weeklyReview>;
  structured?: {
    session: ReviewSession;
    busy: boolean;
    finish: () => void;
    openStep: (destination: ReviewDestination, step: ReviewStep) => void;
    restorePosition: (screen: HTMLElement) => void;
  };
  initialNotice?: string;
  desktopPanel?: boolean;
}) {
  const [checklist, setChecklist] = useState<ChecklistText | null>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(initialNotice);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [addTrigger, setAddTrigger] = useState<HTMLButtonElement>();
  const [optimisticText, setOptimisticText] = useState<string>();
  const changing = useRef(false);
  const checklistRead = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const screen = useRef<HTMLElement>(null);
  const restoredPosition = useRef(false);
  const session = structured?.session;
  useLayoutEffect(() => {
    if (checklist && screen.current && structured && !restoredPosition.current) {
      restoredPosition.current = true;
      structured.restorePosition(screen.current);
    }
  }, [checklist, structured]);
  useEffect(() => { heading.current?.focus(); }, [path]);
  useEffect(() => {
    let active = true;
    const read = ++checklistRead.current;
    const current = () => active && read === checklistRead.current && !changing.current;
    setError('');
    async function load() {
      if (session) return prepareReviewSession(files, session);
      const notice = review ? await prepareWeeklyChecklist(files, review) : undefined;
      return { checklist: await readChecklist(files, path), notice };
    }
    void load()
      .then(({ checklist, notice }) => {
        if (current()) {
          setChecklist(checklist);
          if (notice) setNotice(notice);
        }
      })
      .catch((failure) => { if (current()) setError(errorText(failure)); });
    return () => { active = false; };
  }, [files, path, attempt, review, session]);

  async function change(preview: string, run: (current: ChecklistText) => Promise<ChecklistResult>) {
    if (!checklist || changing.current) return;
    changing.current = true;
    checklistRead.current++;
    setOptimisticText(preview);
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const { checklist: next, outcome } = await run(checklist);
      if (outcome === 'missing') { setChecklist(null); return; }
      setChecklist(next);
      if (outcome === 'reloaded') setNotice('This checklist changed. Showing the latest version.');
      else if (!next.etag) setNotice('Saved. Refresh to check for other changes.');
    } catch (failure) { setError(errorText(failure)); }
    finally {
      checklistRead.current++;
      changing.current = false;
      setOptimisticText(undefined);
      setBusy(false);
    }
  }

  const entries = checklist ? checklistEntries(optimisticText ?? checklist.text) : [];
  const stepOccurrences = new Map<string, number>();
  const items = entries.flatMap((entry) => entry.kind === 'item' ? [entry.item] : []);
  const groups = structured && weeklyReviewGroupLabels(items);
  const done = items.filter(({ checked }) => checked).length;
  return <section ref={screen} className="checklist-screen" aria-labelledby="checklist-heading" aria-busy={busy || structured?.busy}>
    {desktopPanel ? <header className="desktop-review-heading">
      <h2 id="checklist-heading" ref={heading} tabIndex={-1}>Weekly Review</h2>
      <button type="button" className="text-button" disabled={structured?.busy} onClick={onBack}>Close</button>
    </header> : <header className="page-header">
      <div className="title-row">
        <button type="button" className="text-button" data-android-back disabled={structured?.busy} onClick={onBack}><ArrowLeft aria-hidden size={18} /> {backLabel}</button>
      </div>
      <h1 id="checklist-heading" ref={heading} tabIndex={-1}>{structured ? 'Weekly Review' : checklistName(path)}</h1>
    </header>}
    {error && <div><p className="error" role="alert">{error}</p>
      <button type="button" className="text-button" onClick={() => setAttempt((value) => value + 1)}>Retry</button></div>}
    {checklist === undefined && !error && <p role="status">Opening checklist…</p>}
    {checklist === null && <MissingChecklist files={files} path={path} onCreated={() => setAttempt((value) => value + 1)} />}
    {notice && <p role="status" className="checklist-notice">{notice}</p>}
    {footer && checklist && !isTemplatePath(path) && createPortal(structured
      ? <button type="button" className="primary capture-button" disabled={busy || structured.busy} onClick={structured.finish}>Finish Weekly Review</button>
      : <button type="button" className="primary capture-button" disabled={busy}
        onClick={(event) => { setNotice(''); setAddTrigger(event.currentTarget); }}>
        <Plus aria-hidden size="1.125em" /> New item
      </button>, footer)}
    {checklist && addTrigger && <AddChecklistItemDialog files={files} checklist={checklist} trigger={addTrigger}
      onCancel={() => setAddTrigger(undefined)} onSaved={(next) => {
        setChecklist(next); setAddTrigger(undefined); setError('');
        setNotice(next.etag ? 'Item added.' : 'Item added. Refresh to check for other changes.');
      }} />}
    {checklist && <>
      <div className="checklist-summary">
        <p role="status">{items.length ? `${done} of ${items.length} ${desktopPanel && structured ? 'steps' : 'checked'}` : 'This checklist has no items yet.'}</p>
        <div className="record-controls">
          {!structured && done > 0 && <button type="button" className="text-button" disabled={busy}
            onClick={() => void change(uncheckAll(checklist.text), (current) => uncheckEverything(files, current))}>Uncheck all</button>}
          <button type="button" className="text-button" disabled={busy} onClick={() => setAttempt((value) => value + 1)}>Refresh</button>
        </div>
      </div>
      <ul className="checklist-items">
        {entries.map((entry, position) => {
          if (entry.kind === 'gap') return <li key={`gap-${position}`} className="checklist-gap" aria-hidden />;
          const destination = structured && weeklyReviewDestination(entry.item.text);
          const occurrence = stepOccurrences.get(entry.item.text) ?? 0;
          stepOccurrences.set(entry.item.text, occurrence + 1);
          const group = groups?.get(entry.item.line);
          const checkbox = <input type="checkbox" checked={entry.item.checked} disabled={structured?.busy || session?.finishing}
            aria-disabled={busy || undefined} onClick={(event) => { if (changing.current) event.preventDefault(); }}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              void change(setChecked(checklist.text, entry.item.line, checked),
                (current) => session ? checkReviewItem(files, session, current, entry.item.line, checked)
                  : checkItem(files, current, entry.item.line, checked));
            }} />;
          return <li key={entry.item.line}>
            {group && <h2 className="review-group-title">{group}</h2>}
            {structured && destination ? <div className="checklist-item review-step">
              <label aria-label={`Check ${entry.item.text}`}>{checkbox}</label>
              <button type="button" className="text-button" data-review-step={entry.item.text}
                data-review-occurrence={occurrence} disabled={structured.busy} aria-disabled={busy || undefined}
                onClick={() => { if (!changing.current) structured.openStep(destination, { text: entry.item.text, occurrence }); }}>
                <span>{entry.item.text}</span><ChevronRight aria-hidden size={16} />
              </button>
            </div> :
            <label className="checklist-item">
              {checkbox}
              <span>{entry.item.text}</span>
            </label>}
          </li>;
        })}
      </ul>
    </>}
  </section>;
}

/** A linked checklist that does not exist: say so and offer to create it, from a template or empty. */
function MissingChecklist({ files, path, onCreated }: { files: ChecklistFiles; path: string; onCreated: () => void }) {
  const { index } = useChecklistIndex(files);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(template?: string) {
    setBusy(true);
    setError('');
    try {
      if (!await createMissingChecklist(files, path, template)) setError('A checklist with this name appeared in the meantime. Showing it now.');
      onCreated();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <div className="checklist-missing" aria-busy={busy}>
    <p role="alert">This checklist is missing. There is no <code>{path}</code> in the folder.</p>
    {error && <p className="error" role="alert">{error}</p>}
    {index && index.templates.length > 0 && <>
      <h2>Create it from a template</h2>
      <ul className="records">{index.templates.map((template) => <li key={template}>
        <button type="button" className="list-link" disabled={busy} onClick={() => void create(template)}>{checklistName(template)}</button>
      </li>)}</ul>
    </>}
    <button type="button" className="text-button" disabled={busy} onClick={() => void create()}>Create an empty checklist</button>
  </div>;
}

/** Record editor: link an existing checklist, or a new copy of a template once that copy exists. */
export function ChecklistLinkControl({ files, linked, onLink }: {
  files: ChecklistFiles;
  linked: readonly string[];
  onLink: (path: string) => void;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement>();
  const [notice, setNotice] = useState('');
  return <>
    <button type="button" className="text-button" onClick={(event) => { setNotice(''); setTrigger(event.currentTarget); }}>Link checklist</button>
    {notice && <p role="status" className="checklist-notice">{notice}</p>}
    {trigger && <ChecklistLinkPicker files={files} linked={linked} trigger={trigger}
      onLink={(path, message) => { onLink(path); setNotice(message ?? ''); setTrigger(undefined); }} onCancel={() => setTrigger(undefined)} />}
  </>;
}

function ChecklistLinkPicker({ files, linked, trigger, onLink, onCancel }: {
  files: ChecklistFiles;
  linked: readonly string[];
  trigger: HTMLButtonElement;
  onLink: (path: string, notice?: string) => void;
  onCancel: () => void;
}) {
  const { index, setIndex, error, reload } = useChecklistIndex(files);
  const [template, setTemplate] = useState<string>();
  const [creation, setCreation] = useState<{ asTemplate: boolean; trigger: HTMLButtonElement }>();
  const [templateNotice, setTemplateNotice] = useState<string>();
  const templateTrigger = useRef<HTMLButtonElement>(null);
  const dialog = useModalDialog(trigger);
  const available = index?.checklists.filter((path) => !linked.includes(path)) ?? [];
  function backToPicker() {
    setTemplate(undefined);
    setTemplateNotice(undefined);
    requestAnimationFrame(() => templateTrigger.current?.focus());
  }
  return <dialog ref={dialog} className="compact-dialog checklist-link-dialog"
    aria-labelledby={template ? 'template-copy-title' : 'checklist-link-title'}
    onCancel={(event) => {
      event.preventDefault();
      if (template) dialog.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click();
      else onCancel();
    }}>
    <div hidden={!!template}>
    <h2 id="checklist-link-title">Link checklist</h2>
    {!index && !error && <small role="status">Opening checklists…</small>}
    {error && <div><p className="error" role="alert">{error}</p>
      <button type="button" className="text-button" onClick={reload}>Retry</button></div>}
    {index && <div className="checklist-link-groups">
      <section aria-labelledby="link-existing-checklist">
        <h3 id="link-existing-checklist"><Link2 aria-hidden size="1.125em" /> Link existing checklist</h3>
        {available.length ? <ul className="records">{available.map((path) => <li key={path}>
          <button type="button" className="list-link" aria-label={`Link existing checklist ${checklistName(path)}`} onClick={() => onLink(path)}>
            <span className="list-name">{checklistName(path)}</span>
          </button>
        </li>)}</ul> : <p className="quiet-text checklist-empty">No unlinked checklists.</p>}
        <button type="button" className="text-button" onClick={(event) =>
          setCreation({ asTemplate: false, trigger: event.currentTarget })}><Plus aria-hidden size="1.125em" /> New blank checklist</button>
      </section>
      <section aria-labelledby="link-from-template">
        <h3 id="link-from-template"><Files aria-hidden size="1.125em" /> Create from template</h3>
        {index.templates.length ? <ul className="records">{index.templates.map((path) => <li key={path}>
          <button type="button" className="list-link" aria-label={`Create checklist from ${checklistName(path)}`} onClick={(event) => {
            templateTrigger.current = event.currentTarget;
            setTemplate(path);
          }}>
            <span className="list-name">{checklistName(path)}</span>
            <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
          </button>
        </li>)}</ul> : <p className="quiet-text checklist-empty">No templates yet.</p>}
        <button type="button" className="text-button" onClick={(event) =>
          setCreation({ asTemplate: true, trigger: event.currentTarget })}><Plus aria-hidden size="1.125em" /> New template</button>
      </section>
    </div>}
    {!template && <div className="record-controls checklist-dialog-actions">
      <button type="button" className="text-button" data-android-back onClick={onCancel}>Cancel</button>
    </div>}
    </div>
    {template && index && <>
      {templateNotice && <p role="status" className="checklist-notice">{templateNotice}</p>}
      <TemplateCopy files={files} template={template} known={index.checklists}
        onCreated={onLink} onCancel={backToPicker} />
    </>}
    {creation && index && createPortal(<NewChecklistDialog files={files} asTemplate={creation.asTemplate}
      known={creation.asTemplate ? index.templates : index.checklists} trigger={creation.trigger}
      onCancel={() => setCreation(undefined)} onCreated={(path, message) => {
        setCreation(undefined);
        if (!creation.asTemplate) {
          onLink(path, message);
          return;
        }
        setIndex((current) => current && { ...current, templates: [...new Set([...current.templates, path])] });
        templateTrigger.current = creation.trigger;
        setTemplateNotice(message);
        setTemplate(path);
      }} />, document.body)}
  </dialog>;
}
