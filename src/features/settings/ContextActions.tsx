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

export function ContextActions({ name, onRename, onDelete }: {
  name: string;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const actionId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `More actions for @${name}`;

  return <div className="context-actions" onKeyDown={(event) => {
    if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} type="button" className="desktop-icon-button context-more-button"
      aria-label={label} aria-controls={actionId} aria-expanded={expanded} title={label}
      onClick={() => setExpanded(!expanded)}>
      <Ellipsis size="1.05em" aria-hidden="true" />
    </button>
    <div className="context-action-list" id={actionId} hidden={!expanded}>
      <button type="button" className="context-action-button" onClick={onRename}>Rename context</button>
      <button type="button" className="context-action-button context-delete" onClick={onDelete}>Delete context</button>
    </div>
  </div>;
}

/** Asks before a context leaves the reusable list from the Windows sidebar. */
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
