// SPDX-License-Identifier: MIT
import { Ellipsis } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import './contexts.css';

export type ContextEntry = {
  name: string;
  count: number;
  reusable: boolean;
};

export type ContextActionsProps = {
  onRemove: (name: string) => Promise<void>;
  onAdd: (name: string) => Promise<void>;
};

const failed = (failure: unknown) => failure instanceof Error ? failure.message : 'Could not save this context. Try again.';

export function ContextActions({ entry, onRemove, onAdd, onRename, onDelete, fallbackFocus, onStatus }: ContextActionsProps & {
  entry: ContextEntry;
  onRename?: () => void;
  onDelete?: () => void;
  fallbackFocus: () => void;
  onStatus: (message: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const actionId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const { name, reusable } = entry;
  const label = `More actions for @${name}`;

  async function add() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onAdd(name);
      onStatus(`@${name} added to reusable contexts.`);
    } catch (failure) {
      setError(failed(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div className="context-actions" onKeyDown={(event) => {
    if (event.key === 'Escape' && expanded && !removing) {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} type="button" className="desktop-icon-button context-more-button"
      aria-label={label} aria-controls={actionId} aria-expanded={expanded} title={label}
      onClick={() => { setError(''); setExpanded(!expanded); }}>
      <Ellipsis size="1.05em" aria-hidden="true" />
    </button>
    <div className="context-action-list" id={actionId} hidden={!expanded}>
      {reusable ? <button type="button" className="context-action-button"
        onClick={() => { setError(''); setRemoving(true); }}>Remove from reusable contexts</button>
        : <button type="button" className="context-action-button" aria-disabled={busy} onClick={() => void add()}>Add to reusable contexts</button>}
      {onRename && <button type="button" className="context-action-button" onClick={onRename}>Rename context</button>}
      {onDelete && <button type="button" className="context-action-button context-delete" onClick={onDelete}>Delete context</button>}
      {!removing && error && <p className="error" role="alert">{error}</p>}
    </div>
    {removing && <RemoveContextDialog entry={entry} onRemove={onRemove} onClose={() => setRemoving(false)} onRemoved={() => {
      const origin = trigger.current;
      onStatus(`@${name} removed from reusable contexts.`);
      // An unused entry leaves the list after removal, so its actions can no longer receive focus.
      requestAnimationFrame(() => { if (!origin?.isConnected) fallbackFocus(); });
    }} />}
  </div>;
}

/** Asks before a context leaves the reusable list. Settings and the Windows sidebar share it. */
export function RemoveContextDialog({ entry: { name, count }, onRemove, onRemoved, onClose }: {
  entry: ContextEntry;
  onRemove: (name: string) => Promise<void>;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  useEffect(() => { cancel.current?.focus(); }, []);

  async function remove() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onRemove(name);
      onRemoved();
      onClose();
    } catch (failure) {
      setError(failed(failure));
      setBusy(false);
    } finally {
      submitting.current = false;
    }
  }

  return <CompactDialog title={`Remove @${name} from reusable contexts?`} busy={busy} onCancel={onClose}>
    <form className="editor context-action-dialog" onSubmit={(event: FormEvent) => { event.preventDefault(); void remove(); }}>
      <p>{count
        ? `${count === 1 ? 'The tagged item keeps' : `The ${count} tagged items keep`} @${name}. You can still filter by it while it is in use.`
        : `@${name} is unused. You can add it again from Settings.`}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="record-controls">
        <button ref={cancel} type="button" className="context-action-button" data-android-back disabled={busy}
          onClick={onClose}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>Remove from reusable contexts</button>
      </div>
    </form>
  </CompactDialog>;
}
