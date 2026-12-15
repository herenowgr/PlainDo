// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { editableFiles, listNames } from '../../application/recordEditor.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import { sharedCaptureDraft } from '../../application/sharedCapture.ts';
import type { SharedDraft } from '../../platform/androidApp.ts';

export function SharedCapture({ draft, onBack, onDiscard, onSave }: {
  draft: SharedDraft;
  onBack: () => void;
  onDiscard: () => Promise<void>;
  onSave: (description: string, links: string[], destination: EditableFile) => Promise<void>;
}) {
  const [initial] = useState(() => sharedCaptureDraft(draft.text, draft.files));
  const [description, setDescription] = useState(initial.description);
  const [destination, setDestination] = useState<EditableFile>('inbox.txt');
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [problem, setProblem] = useState('');

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setProblem('');
    try { await action(); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The shared item could not be saved.'); }
    finally { setBusy(false); }
  }

  return <form className="editor" onSubmit={(event) => {
    event.preventDefault();
    void perform(() => onSave(description, initial.links, destination));
  }}>
    <button type="button" className="text-button" data-android-back disabled={busy} onClick={onBack}><ArrowLeft aria-hidden size={18} /> Back</button>
    <h1>New Item</h1>
    <label>Description<textarea value={description} onChange={(event) => setDescription(event.currentTarget.value)}
      rows={3} required autoFocus disabled={busy} /></label>
    <label>Destination
      <Select label="Destination" value={destination} disabled={busy} onChange={(value) => setDestination(value as EditableFile)}>
        {editableFiles.map((file) => <option key={file} value={file}>{listNames[file]}</option>)}
      </Select>
    </label>
    {(initial.links.length > 0 || draft.files.length > 0) && <ul className="records shared-capture-items" aria-label="Shared links and files">
      {initial.links.map((link) => <li key={link}>{link}</li>)}
      {draft.files.map(({ id, name }) => <li key={id}>{name}</li>)}
    </ul>}
    {draft.textTruncated && <p role="status">Only the beginning of the shared text could be imported.</p>}
    {draft.unavailable > 0 && <p role="status">{draft.unavailable === 1 ? 'One shared file could not be imported.'
      : `${draft.unavailable} shared files could not be imported.`}</p>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {confirmDiscard ? <div className="record-controls">
      <button type="button" className="primary danger-button" disabled={busy} onClick={() => void perform(onDiscard)}>Discard shared item</button>
      <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDiscard(false)}>Keep draft</button>
    </div> : <div className="record-controls">
      <button type="submit" className="primary" disabled={busy || !description.trim()}>{destination === 'inbox.txt' ? 'Save to Inbox' : 'Continue'}</button>
      <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmDiscard(true)}>Discard</button>
    </div>}
  </form>;
}
