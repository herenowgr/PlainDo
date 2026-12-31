// SPDX-License-Identifier: MIT
import { ChevronRight } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { ContextActions } from './ContextActions.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import { isDesktop } from '../../platform/windows.ts';
import type { ContextActionsProps, ContextEntry } from './ContextActions.tsx';

export function ContextSettings({ entries, onChange, onAdd, initiallyOpen = false }: Pick<ContextActionsProps, 'onAdd'> & {
  initiallyOpen?: boolean;
  entries: readonly ContextEntry[];
  onChange: (name: string, replacement: string | null, confirmedCount?: number) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(!isDesktop || initiallyOpen);
  const [selected, setSelected] = useState('');
  const [editing, setEditing] = useState<'add' | 'rename' | 'delete'>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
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
      if (editing !== 'add') requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
      setSelected('');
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

  const list = <ul className="context-settings-list">
    {entries.map((entry) => <li className="context-settings-row" key={entry.name}>
      <span className="context-settings-label">@{entry.name}</span>
      <small>{entry.count > 0 && <>{!entry.reusable && 'In use only · '}Found in {entry.count} {entry.count === 1 ? 'item' : 'items'}</>}</small>
      <ContextActions name={entry.name}
        onRename={() => {
          setSelected(entry.name); setName(entry.name); setStatus(''); setError(''); setEditing('rename');
        }}
        onDelete={() => {
          setSelected(entry.name); setStatus(''); setError(''); setEditing('delete');
        }} />
    </li>)}
  </ul>;

  const title = isDesktop ? <button type="button" className="text-button context-toggle" aria-expanded={expanded}
    onClick={() => setExpanded(!expanded)}>Contexts <ChevronRight size={16} aria-hidden /></button> : 'Contexts';
  return <SettingsGroup title={title} id="context-settings-heading" headingRef={heading} focusable className="context-settings"
    action={<button type="button" className="text-button section-action" disabled={busy}
      onClick={() => { setName(''); setStatus(''); setError(''); setEditing('add'); }}>New context</button>}>
    {expanded && <>
      <p>Use contexts to filter actions by where or how you can do them.</p>
      {entries.length ? list : <p>No contexts yet.</p>}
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
  </SettingsGroup>;
}
