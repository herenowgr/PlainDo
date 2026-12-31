// SPDX-License-Identifier: MIT
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Ellipsis, Plus } from 'lucide-react';
import {
  addChecklistItem, checkItem, checklistOperations, correctedUncheck, createMissingChecklist, discardChecklistChanges,
  firstUncheckBlocker, loadChecklist, needsUncheckCorrection, uncheckBlockerMessage, uncheckEverything,
} from '../../application/checklists.ts';
import { BackButton } from '../../design/BackButton.tsx';
import type { ChecklistFiles, ChecklistResult, ChecklistText } from '../../application/checklists.ts';
import { toggleChecklistItem, withoutChecklistBom } from '../../core/models/checklistChecks.ts';
import { prepareWeeklyChecklist } from '../../application/weeklyReview.ts';
import { checkReviewItem, prepareReviewSession, savedChecklistText, weeklyReviewDestination, weeklyReviewGroupLabels } from '../../application/weeklyReviewSession.ts';
import type { ReviewDestination, ReviewSession } from '../../application/weeklyReviewSession.ts';
import type { ReviewStep } from '../../platform/reviewPosition.ts';
import { isDesktop } from '../../platform/windows.ts';
import type { weeklyReview } from '../../core/models/weeklyReview.ts';
import { checklistEntries, checklistName, checklistItems, isTemplatePath, uncheckAll } from '@plaindo/gtdtxt-core/models/checklists';
import { ChecklistItemDialog } from './ChecklistDialogs.tsx';
import { ChecklistsContext, errorText, useChecklistIndex } from './Checklists.tsx';
import './checklists.css';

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
    onProgress?: (progress: { checked: number; total: number }) => void;
  };
  initialNotice?: string;
  desktopPanel?: boolean;
}) {
  const [checklist, setChecklist] = useState<ChecklistText | null>();
  const [savedText, setSavedText] = useState<string>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(initialNotice);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [addTrigger, setAddTrigger] = useState<HTMLButtonElement>();
  const [uncheckDraft, setUncheckDraft] = useState<{ line: number; text: string; trigger: HTMLInputElement; original: ChecklistText }>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [optimisticText, setOptimisticText] = useState<string>();
  const [operations] = useState(checklistOperations);
  const heading = useRef<HTMLHeadingElement>(null);
  const screen = useRef<HTMLElement>(null);
  const restoredPosition = useRef(false);
  const session = structured?.session;
  // Until the server answers, show the copy saved on this device, read-only.
  const refreshing = checklist === undefined && !error && savedText !== undefined;
  const shownText = checklist ? optimisticText ?? checklist.text : refreshing ? savedText : undefined;
  useLayoutEffect(() => {
    if (shownText !== undefined && screen.current && structured && !restoredPosition.current) {
      restoredPosition.current = true;
      structured.restorePosition(screen.current);
    }
  }, [shownText, structured]);
  useEffect(() => { heading.current?.focus(); }, [path]);
  useEffect(() => {
    let active = true;
    const latest = operations.beginRead();
    const current = () => active && latest();
    setError('');
    if (checklist === undefined) void savedChecklistText(files, path, session).then((text) => { if (active) setSavedText(text); });
    void loadChecklist(files, path, session && (() => prepareReviewSession(files, session)),
      review && (() => prepareWeeklyChecklist(files, review)))
      .then(({ checklist, notice }) => {
        if (current()) {
          setChecklist(checklist);
          if (notice) setNotice(notice);
        }
      })
      .catch((failure) => { if (current()) setError(errorText(failure)); });
    return () => { active = false; };
  }, [files, path, attempt, review, session]);

  async function change(preview: string, run: (current: ChecklistText) => Promise<ChecklistResult>, reportInDialog = false) {
    if (!checklist || checklist.conflict || checklist.confirming || checklist.creating || !operations.beginWrite()) return;
    setOptimisticText(preview);
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const { checklist: next, outcome } = await run(checklist);
      if (outcome === 'missing') { setChecklist(null); return; }
      setChecklist(next);
      if (outcome === 'reloaded' && !next.cached) setNotice('This checklist changed. Showing the latest version.');
      else if (!next.etag) setNotice('Saved. Refresh to check for other changes.');
    } catch (failure) {
      if (reportInDialog) throw failure;
      setError(errorText(failure));
    }
    finally {
      operations.endWrite();
      setOptimisticText(undefined);
      setBusy(false);
    }
  }

  async function discardPendingChecks() {
    if (!files.discardChecks || busy) return;
    setBusy(true);
    setError('');
    try {
      await discardChecklistChanges(files, path);
      setConfirmDiscard(false);
      setAttempt((value) => value + 1);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  const entries = shownText !== undefined ? checklistEntries(withoutChecklistBom(shownText)) : [];
  const offline = !!(checklist?.cached || checklist?.pending);
  const queueSupported = !!files.queueChecks && !session && !review && !isTemplatePath(path);
  const canEdit = !checklist?.conflict && !checklist?.confirming && !checklist?.removing && !checklist?.creating;
  const stepOccurrences = new Map<string, number>();
  const items = entries.flatMap((entry) => entry.kind === 'item' ? [entry.item] : []);
  const groups = structured && weeklyReviewGroupLabels(items);
  const done = items.filter(({ checked }) => checked).length;
  const resetInMenu = !isDesktop && !desktopPanel && !structured && !review && !isTemplatePath(path);
  const showReset = !structured && done > 0;
  const resetDisabled = busy || !canEdit || (offline && !queueSupported);
  const title = <h1 id="checklist-heading" ref={heading} tabIndex={-1}>{structured ? 'Weekly Review' : checklistName(path)}</h1>;
  const reportProgress = structured?.onProgress;
  const remember = useContext(ChecklistsContext)?.progress.remember;
  const savedItems = checklist?.path === path && !checklist.removing && !checklist.conflict ? checklistItems(withoutChecklistBom(checklist.text)) : undefined;
  const savedTotal = savedItems?.length;
  const savedDone = savedItems?.filter(({ checked }) => checked).length;
  useEffect(() => {
    if (savedDone !== undefined && savedTotal !== undefined) reportProgress?.({ checked: savedDone, total: savedTotal });
  }, [reportProgress, savedDone, savedTotal]);

  useEffect(() => {
    if (savedTotal !== undefined && savedDone !== undefined) {
      remember?.(path, savedTotal ? `${savedDone} of ${savedTotal} done` : undefined);
    } else if (checklist === null || checklist?.removing || checklist?.conflict) remember?.(path);
  }, [remember, path, savedTotal, savedDone, checklist]);

  function resetChecks(menu?: HTMLDetailsElement | null) {
    if (!checklist || resetDisabled || operations.writing) return;
    if (menu) menu.open = false;
    const blocked = firstUncheckBlocker(checklist.text);
    if (blocked) {
      menu?.querySelector('summary')?.focus({ preventScroll: true });
      setNotice(uncheckBlockerMessage(blocked, 'Uncheck it individually so you can change its text.'));
      return;
    }
    // The optimistic reset hides the menu as soon as the count reaches zero.
    if (menu) heading.current?.focus({ preventScroll: true });
    void change(uncheckAll(checklist.text), (current) => uncheckEverything(files, current));
  }

  return <section ref={screen} className="checklist-screen" aria-labelledby="checklist-heading" aria-busy={busy || structured?.busy}>
    {desktopPanel ? <header className="desktop-review-heading">
      <h2 id="checklist-heading" ref={heading} tabIndex={-1}>Weekly Review</h2>
      <button type="button" className="text-button" disabled={structured?.busy} onClick={onBack}>Close</button>
    </header> : <header className="page-header">
      <div className="title-row">
        <BackButton data-android-back disabled={structured?.busy} onClick={onBack}>{backLabel}</BackButton>
      </div>
      {resetInMenu ? <div className="checklist-title-row">
        {title}
        {showReset && <details className="row-menu checklist-reset-menu">
          <summary aria-label="More checklist actions"><Ellipsis aria-hidden size="1.25em" /></summary>
          <div className="row-menu-content">
            <button type="button" className="text-button destructive-action" disabled={!checklist || resetDisabled}
              onClick={(event) => resetChecks(event.currentTarget.closest('details'))}>Uncheck all</button>
          </div>
        </details>}
      </div> : title}
    </header>}
    {error && <div><p className="error" role="alert">{error}</p>
      <button type="button" className="text-button" onClick={() => setAttempt((value) => value + 1)}>Retry</button></div>}
    {checklist === undefined && !error && !refreshing && <p role="status">Opening checklist…</p>}
    {checklist === null && <MissingChecklist files={files} path={path} onCreated={() => setAttempt((value) => value + 1)} />}
    {checklist?.conflict ? <div>
      <p role="alert" className="checklist-warning">{checklist.removing
        ? 'This file changed on the server. Cancel the pending deletion and review the current version before deleting.'
        : checklist.creating ? 'WebDAV could not confirm this draft at its current name. Open Checklists to rename it.'
        : 'This checklist changed on the server. Your changes are still pending.'}</p>
      {files.discardChecks && (confirmDiscard ? <div className="record-controls">
        <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDiscard(false)}>Keep pending changes</button>
        <button type="button" className="text-button destructive-action" disabled={busy} onClick={() => void discardPendingChecks()}>Discard pending changes</button>
      </div> : <button type="button" className="text-button" onClick={() => setConfirmDiscard(true)}>Review pending changes</button>)}
    </div>
      : checklist?.removing ? <p role="status" className="checklist-notice">Deletion saved on this device. Waiting to sync.</p>
      : checklist?.creating ? <p role="status" className="checklist-notice">New checklist saved on this device. Waiting to sync.</p>
      : checklist?.confirming ? <p role="status" className="checklist-notice">Waiting for WebDAV to confirm the previous write.</p>
      : checklist?.pending ? <p role="status" className="checklist-notice">Checklist changes saved on this device. Waiting to sync.</p>
      : checklist?.cached && <p role="status" className="checklist-warning">{queueSupported
        ? 'Showing the last synced checklist. Changes will sync when WebDAV reconnects.'
        : 'Showing the last synced checklist. Reconnect to make changes.'}</p>}
    {notice && <p role="status" className="checklist-notice">{notice}</p>}
    {footer && shownText !== undefined && !isTemplatePath(path) && createPortal(structured
      ? <button type="button" className="primary capture-button" disabled={!checklist || busy || structured.busy || offline} onClick={structured.finish}>Finish Weekly Review</button>
      : <button type="button" className="primary capture-button"
        disabled={!checklist || busy || !canEdit || (offline && !(queueSupported && files.queueAppend))}
        onClick={(event) => { setNotice(''); setAddTrigger(event.currentTarget); }}>
        <Plus aria-hidden size="1.125em" /> New item
      </button>, footer)}
    {checklist && addTrigger && <ChecklistItemDialog trigger={addTrigger}
      onCancel={() => setAddTrigger(undefined)} onSave={async (item) => {
        const next = await addChecklistItem(files, checklist, item);
        setChecklist(next); setAddTrigger(undefined); setError('');
        setNotice(next.pending ? '' : next.etag ? 'Item added.' : 'Item added. Refresh to check for other changes.');
      }} />}
    {checklist && uncheckDraft && <ChecklistItemDialog trigger={uncheckDraft.trigger} correction={uncheckDraft.text}
      blocked={offline ? 'Reconnect and refresh the checklist to change this item.' : undefined}
      onCancel={() => setUncheckDraft(undefined)} onSave={async (item) => {
        if (checklist !== uncheckDraft.original || !canEdit || operations.writing) {
          throw new Error('This checklist changed. Close this form and try again.');
        }
        const { line } = uncheckDraft;
        await change(correctedUncheck(checklist.text, line, item),
          (current) => session ? checkReviewItem(files, session, current, line, false, item)
            : checkItem(files, current, line, false, item), true);
        setUncheckDraft(undefined);
      }} />}
    {shownText !== undefined && <>
      <div className="checklist-summary">
        <p role="status">{items.length ? `${done} of ${items.length} ${desktopPanel && structured ? 'steps' : 'checked'}` : 'This checklist has no items yet.'}</p>
        <div className="record-controls">
          {!resetInMenu && showReset && <button type="button" className="text-button" disabled={!checklist || resetDisabled}
            onClick={() => resetChecks()}>Uncheck all</button>}
          <button type="button" className="text-button" disabled={busy || refreshing} onClick={() => setAttempt((value) => value + 1)}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>
      <ul className="checklist-items">
        {entries.map((entry, position) => {
          if (entry.kind === 'gap') return <li key={`gap-${position}`} className="checklist-gap" aria-hidden />;
          const destination = structured && weeklyReviewDestination(entry.item.text);
          const occurrence = stepOccurrences.get(entry.item.text) ?? 0;
          stepOccurrences.set(entry.item.text, occurrence + 1);
          const group = groups?.get(entry.item.line);
          const checkbox = <input type="checkbox" checked={entry.item.checked}
            disabled={!checklist || structured?.busy || session?.finishing || !canEdit || (offline && !queueSupported)}
            aria-disabled={busy || undefined} onClick={(event) => { if (operations.writing) event.preventDefault(); }}
            onChange={(event) => {
              if (!checklist) return;
              const checked = event.currentTarget.checked;
              if (!checked && needsUncheckCorrection(entry.item)) {
                setUncheckDraft({ line: entry.item.line, text: entry.item.text, trigger: event.currentTarget, original: checklist });
                return;
              }
              void change(toggleChecklistItem(checklist.text, entry.item.line, checked),
                (current) => session ? checkReviewItem(files, session, current, entry.item.line, checked)
                  : checkItem(files, current, entry.item.line, checked));
            }} />;
          return <li key={entry.item.line}>
            {group && <h2 className="review-group-title">{group}</h2>}
            {structured && destination ? <div className="checklist-item review-step">
              <label aria-label={`Check ${entry.item.text}`}>{checkbox}</label>
              <button type="button" className="text-button" data-review-step={entry.item.text}
                data-review-occurrence={occurrence} disabled={structured.busy} aria-disabled={busy || undefined}
                onClick={() => { if (!operations.writing) structured.openStep(destination, { text: entry.item.text, occurrence }); }}>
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
  const templates = index?.templates.filter((name) => !files.pendingDeletions?.includes(name)) ?? [];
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
    {templates.length > 0 && <>
      <h2>Create it from a template</h2>
      <ul className="records">{templates.map((template) => <li key={template}>
        <button type="button" className="list-link" disabled={busy} onClick={() => void create(template)}>{checklistName(template)}</button>
      </li>)}</ul>
    </>}
    <button type="button" className="text-button" disabled={busy} onClick={() => void create()}>Create an empty checklist</button>
  </div>;
}
