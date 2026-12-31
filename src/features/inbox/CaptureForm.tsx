// SPDX-License-Identifier: MIT
import { ArrowLeft } from 'lucide-react';
import { isDesktop } from '../../platform/windows.ts';
import { Select } from '../../design/Select.tsx';
import { useUnsavedChanges } from '../../design/UnsavedChanges.tsx';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { editableFiles, listNames } from '../../application/recordEditor.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import type { ListPage } from './page.ts';

export function captureStart(from: ListPage): EditableFile {
  return from === 'Home' || from === 'done.txt' ? 'inbox.txt' : from === 'Next Actions' ? 'todo.txt' : from;
}

/** The page footer owns the primary action so it stays in the same place as in the editor. */
export function CaptureForm({ from, onCancel, onSave, onDestination, onDetails }: {
  from: ListPage;
  onCancel: () => void;
  onSave: (value: string, destination: EditableFile) => void;
  onDestination: (destination: EditableFile) => void;
  onDetails: (description: string) => void;
}) {
  const [description, setDescription] = useState('');
  const [destination, setDestination] = useState<EditableFile>(captureStart(from));
  useUnsavedChanges(description.trim() !== '');

  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(description, destination);
  }

  const picker = <Select label="Destination" rowValue={isDesktop ? undefined : listNames[destination]} value={destination} onChange={(value) => {
    setDestination(value as EditableFile);
    onDestination(value as EditableFile);
  }}>
    {editableFiles.map((file) => <option key={file} value={file}>{listNames[file]}</option>)}
  </Select>;

  return (
    <form className="editor" id="capture-form" onSubmit={submit} onReset={(event) => { event.preventDefault(); onCancel(); }}>
      {isDesktop && <button type="button" className="text-button" data-android-back onClick={onCancel}><ArrowLeft aria-hidden size={18} /> Cancel</button>}
      <h1>New Item</h1>
      {!isDesktop && picker}
      <label>Description<input dir="auto" value={description} onChange={(event) => setDescription(event.currentTarget.value)} required autoFocus /></label>
      {isDesktop && <label>Destination{picker}</label>}
      {destination === 'inbox.txt' && <button type="button" className="text-button" onClick={() => onDetails(description)}>More details</button>}
    </form>
  );
}
