// SPDX-License-Identifier: MIT
import { ArrowLeft } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { editableFiles, listNames } from '../../application/recordEditor.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import { sharedCaptureDraft, type ShareProgress } from '../../application/sharedCapture.ts';
import type { SharedDraft } from '../../platform/androidApp.ts';

export type SharedCaptureEdits = { description: string; destination: EditableFile };

export function SharedCapture({ draft, edits, footer, confirm, onBack, onDiscard, onSave }: {
  draft: SharedDraft;
  footer: HTMLElement | null;
  confirm?: boolean;
  edits?: SharedCaptureEdits;
  onBack: (edits: SharedCaptureEdits) => void;
  onDiscard: () => Promise<void>;
  onSave: (description: string, links: string[], destination: EditableFile, progress: ShareProgress) => Promise<void>;
}) {
  const [initial] = useState(() => sharedCaptureDraft(draft.text, draft.files, draft.subject));
  const [description, setDescription] = useState(edits?.description ?? initial.description);
  const [destination, setDestination] = useState<EditableFile>(edits?.destination ?? 'inbox.txt');
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(!!confirm);
  const [problem, setProblem] = useState('');

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setProblem('');
    try { await action(); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The shared item could not be saved.'); }
    finally { setBusy(false); }
  }

  const [staged] = useState<ShareProgress['staged']>(() => new Map());
  const [status, setStatus] = useState<Record<string, string>>({});
  const report = (id: string, state: string) => setStatus(current => ({ ...current, [id]: state }));
  const actions = <div className="record-controls shared-capture-controls">
    {confirmDiscard ? <>
      <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDiscard(false)}>Keep draft</button>
      <button type="button" className="primary danger-button" disabled={busy} onClick={() => void perform(onDiscard)}>Discard shared item</button>
    </> : <>
      <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDiscard(true)}>Discard</button>
      <button type="submit" form="shared-capture" className="primary" disabled={busy || !description.trim()}>
        {Object.values(status).includes('Import failed') ? 'Retry' : destination === 'inbox.txt' ? 'Save to Inbox' : 'Continue'}
      </button>
    </>}
  </div>;
  return <form id="shared-capture" className="editor" onSubmit={(event) => {
    event.preventDefault();
    if (busy || confirmDiscard || !description.trim()) return;
    void perform(() => onSave(description, initial.links, destination, { staged, report }));
  }}>
    <button type="button" className="text-button" data-android-back disabled={busy}
      onClick={() => onBack({ description, destination })}><ArrowLeft aria-hidden size={18} /> Back</button>
    <h1>New Item</h1>
    <label>Destination
      <Select label="Destination" value={destination} disabled={busy} onChange={(value) => setDestination(value as EditableFile)}>
        {editableFiles.map((file) => <option key={file} value={file}>{listNames[file]}</option>)}
      </Select>
    </label>
    <label>Description<textarea value={description} onChange={(event) => setDescription(event.currentTarget.value)}
      rows={3} required autoFocus disabled={busy} /></label>
    {draft.textTruncated && <p role="status">Only the beginning of the shared text could be imported.</p>}
    {initial.links.length > 0 && <section><h2>Links</h2>
      <ul className="records shared-capture-items">
        {initial.links.map(link => <li key={link}>{link}</li>)}
      </ul>
    </section>}
    {draft.files.length > 0 && <section><h2>Files</h2>
      <ul className="records shared-capture-items" aria-live="polite">
        {draft.files.map(({ id, name }) => <li key={id}>{name}
          <small className={status[id] === 'Import failed' ? 'error' : undefined}>{status[id] ?? 'Pending'}</small>
        </li>)}
      </ul>
    </section>}
    {draft.unavailable > 0 && <p role="status">{draft.unavailable === 1 ? 'One shared file could not be imported.'
      : `${draft.unavailable} shared files could not be imported.`}</p>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {footer ? createPortal(actions, footer) : actions}
  </form>;
}
