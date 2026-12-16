// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Select } from '../../design/Select.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';

export function ContextSettings({ entries, onChange, onAdd }: {
  entries: readonly { name: string; count: number }[];
  onChange: (name: string, replacement: string | null, confirmedCount?: number) => Promise<void>;
  onAdd: (name: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState('');
  const [editing, setEditing] = useState<'add' | 'rename' | 'delete'>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const context = entries.find((entry) => entry.name === selected);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editing || busy || (editing !== 'add' && !context)) return;
    setBusy(true);
    setError('');
    try {
      if (editing === 'add') await onAdd(name);
      else if (context) await onChange(context.name, editing === 'rename' ? name : null,
        editing === 'delete' ? context.count : undefined);
      setSelected(editing === 'delete' ? '' : name.trim().replace(/^@/u, ''));
      setStatus(editing === 'add' ? 'Context added.' : editing === 'rename' ? 'Context renamed.' : 'Context deleted.');
      setEditing(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this context.');
    } finally {
      setBusy(false);
    }
  }

  function closeEditor() {
    setEditing(undefined);
    setError('');
  }

  return <section className="settings-section context-settings" aria-labelledby="context-settings-heading">
    <div className="title-row">
      <h2 id="context-settings-heading">Contexts</h2>
      <button type="button" className="text-button" disabled={busy}
        onClick={() => { setName(''); setStatus(''); setError(''); setEditing('add'); }}>New context</button>
    </div>
    {!entries.length && <p>No saved contexts.</p>}
    {entries.length > 0 && <label className="query-search">Context
      <Select label="Context" value={context?.name ?? ''} disabled={busy} onChange={(value) => {
        setSelected(value);
        setEditing(undefined);
        setError('');
        setStatus('');
      }}>
        <option value="">Choose context</option>
        {entries.map(({ name }) => <option value={name} key={name}>@{name}</option>)}
      </Select>
    </label>}
    {context && <>
      <p className={context.count ? 'context-usage' : undefined}>
        {context.count ? `Used in ${context.count} ${context.count === 1 ? 'record' : 'records'}.` : 'Unused.'}
      </p>
      <div className="record-controls context-settings-actions">
        <button type="button" className="text-button" onClick={() => { setName(context.name); setStatus(''); setEditing('rename'); }}>Rename context</button>
        <button type="button" className="text-button context-delete"
          onClick={() => { setStatus(''); setEditing('delete'); }}>Delete context</button>
      </div>
    </>}
    {editing && <CompactDialog title={editing === 'add' ? 'New context' : editing === 'rename' ? 'Rename context' : 'Delete context?'} busy={busy} onCancel={closeEditor}>
        <form className="editor" onSubmit={(event) => void submit(event)}>
          {editing !== 'delete' && <label>{editing === 'add' ? 'Context name' : 'New context name'}
            <input value={name} required autoFocus autoCapitalize="off" disabled={busy} onChange={(event) => setName(event.currentTarget.value)} />
          </label>}
          {editing === 'delete' && context && <p>{context.count
            ? `Deleting @${context.name} removes it from ${context.count} ${context.count === 1 ? 'record. That record stays in its list.' : 'records. Those records stay in their lists.'}`
            : `Delete @${context.name} from the context list?`}</p>}
          {error && <p role="alert" className="error">{error}</p>}
          <div className="record-controls">
            <button type="button" className="text-button" data-android-back disabled={busy} autoFocus={editing === 'delete'}
              onClick={closeEditor}>Cancel</button>
            <button type="submit" className={editing === 'delete' ? 'primary danger-button' : 'primary'}
              disabled={busy}>
              {editing === 'add' ? 'Add context' : editing === 'rename' ? 'Save name' : 'Delete context'}
            </button>
          </div>
        </form>
      </CompactDialog>}
    {status && <p role="status">{status}</p>}
  </section>;
}
