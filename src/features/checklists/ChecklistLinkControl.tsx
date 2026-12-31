// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Files, Link2, Plus } from 'lucide-react';
import type { ChecklistFiles } from '../../application/checklists.ts';
import { checklistName, isTemplatePath } from '@plaindo/gtdtxt-core/models/checklists';
import { NewChecklistDialog } from './ChecklistDialogs.tsx';
import { useModalDialog } from '../useModalDialog.ts';
import { DirectoryNotice,TemplateCopy,useChecklistIndex } from './Checklists.tsx';
import './checklists.css';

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
  const pending = new Set(files.pendingCreations?.map(({ path }) => path));
  const drafts = files.pendingCreations?.filter(({ path }) => !isTemplatePath(path) && !linked.includes(path)) ?? [];
  const available = index?.checklists.filter((path) => !linked.includes(path) && !files.pendingDeletions?.includes(path) && !pending.has(path)) ?? [];
  const templates = index?.templates.filter((path) => !files.pendingDeletions?.includes(path) && !pending.has(path)) ?? [];
  const knownChecklists = [...new Set([...(index?.checklists ?? []), ...[...pending].filter((path) => !isTemplatePath(path))])];
  const checklistState = index?.state?.checklists ?? 'fresh';
  const templateState = index?.state?.templates ?? 'fresh';
  const canCreate = checklistState === 'fresh' || checklistState === 'cached' && !!files.queueCreate;
  const localLinkNotice = 'The link will sync after WebDAV confirms the checklist.';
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
        <DirectoryNotice name="checklists" state={checklistState} retry={reload} />
        {available.length || drafts.length ? <ul className="records">{available.map((path) => <li key={path}>
          <button type="button" className="list-link" aria-label={`Link existing checklist ${checklistName(path)}`} onClick={() => onLink(path)}>
            <span className="list-name">{checklistName(path)}</span>
          </button>
        </li>)}{drafts.map(({ path, conflict }) => <li key={path}>
          <button type="button" className="list-link" aria-label={`Link draft checklist ${checklistName(path)}`} onClick={() => onLink(path, localLinkNotice)}>
            <span className="list-name">{checklistName(path)}<small className="quiet-text">{conflict ? 'Needs a new name' : 'Creation pending'}</small></span>
          </button>
        </li>)}</ul> : checklistState === 'fresh' && <p className="quiet-text checklist-empty">No unlinked checklists.</p>}
        <button type="button" className="text-button" disabled={!canCreate} onClick={(event) =>
          setCreation({ asTemplate: false, trigger: event.currentTarget })}><Plus aria-hidden size="1.125em" /> New blank checklist</button>
      </section>
      <section aria-labelledby="link-from-template">
        <h3 id="link-from-template"><Files aria-hidden size="1.125em" /> Create from template</h3>
        <DirectoryNotice name="templates" state={templateState} retry={reload} />
        {templates.length ? <ul className="records">{templates.map((path) => <li key={path}>
          <button type="button" className="list-link" disabled={templateState === 'unavailable' || !canCreate} aria-label={`Create checklist from ${checklistName(path)}`} onClick={(event) => {
            templateTrigger.current = event.currentTarget;
            setTemplate(path);
          }}>
            <span className="list-name">{checklistName(path)}</span>
            <ChevronRight className="record-open-icon" aria-hidden size="1.125em" />
          </button>
        </li>)}</ul> : templateState === 'fresh' && <p className="quiet-text checklist-empty">No templates yet.</p>}
        <button type="button" className="text-button" disabled={templateState !== 'fresh'} onClick={(event) =>
          setCreation({ asTemplate: true, trigger: event.currentTarget })}><Plus aria-hidden size="1.125em" /> New template</button>
      </section>
    </div>}
    {!template && <div className="record-controls checklist-dialog-actions">
      <button type="button" className="text-button" data-android-back onClick={onCancel}>Cancel</button>
    </div>}
    </div>
    {template && index && <>
      {templateNotice && <p role="status" className="checklist-notice">{templateNotice}</p>}
      <TemplateCopy files={files} template={template} known={knownChecklists} offline={checklistState === 'cached'}
        onCreated={(path, message) => onLink(path, checklistState === 'cached' ? localLinkNotice : message)} onCancel={backToPicker} />
    </>}
    {creation && index && createPortal(<NewChecklistDialog files={files} asTemplate={creation.asTemplate}
      offline={!creation.asTemplate && checklistState === 'cached'}
      known={creation.asTemplate ? index.templates : knownChecklists} trigger={creation.trigger}
      onCancel={() => setCreation(undefined)} onCreated={(path, message) => {
        setCreation(undefined);
        if (!creation.asTemplate) {
          onLink(path, checklistState === 'cached' ? localLinkNotice : message);
          return;
        }
        setIndex((current) => current && { ...current, templates: [...new Set([...current.templates, path])] });
        templateTrigger.current = creation.trigger;
        setTemplateNotice(message);
        setTemplate(path);
      }} />, document.body)}
  </dialog>;
}
