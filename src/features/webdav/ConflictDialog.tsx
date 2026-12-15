// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { memo, useEffect, useRef, useState } from 'react';
import type { Collection } from '../../core/models/collection.ts';
import { resolutionTarget } from '../../sync/webdav/resolution.ts';
import type { ConflictChoice, ConflictReview } from '../../sync/webdav/resolution.ts';
import { summarizeTextChanges } from './conflictChanges.ts';

type Choice = ConflictChoice['kind'];

const ChangeSummary = memo(function ChangeSummary({ before, after }: { before: string; after: string }) {
  if (before === after) return <p>No changes.</p>;
  const changes = summarizeTextChanges(before, after);
  if (!changes) return <p>Open the full text to compare these versions.</p>;
  if (!changes.removed.length && !changes.added.length) return <p>Only text encoding or line endings changed.</p>;

  return (
    <dl className="sync-versions conflict-changes">
      {(['removed', 'added'] as const).map((kind) => {
        const lines = changes[kind];
        if (!lines.length) return null;
        const shown = lines.slice(0, 2);
        return <div key={kind}>
          <dt>{lines.length === 1 ? '1 line' : `${lines.length} lines`} {kind}{shown.length < lines.length && ' · first 2 shown'}</dt>
          <dd><pre>{shown.map((line) => line || '(blank line)').join('\n')}</pre></dd>
        </div>;
      })}
    </dl>
  );
});

export function ConflictDialog({ review, folder = false, saving, error, close, apply, trigger }: {
  review: ConflictReview;
  /** Lists kept in a device folder: the other side is the folder, not a server. */
  folder?: boolean;
  saving: boolean;
  error: string;
  close: () => void;
  apply: (choice: ConflictChoice) => void;
  trigger: HTMLButtonElement | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [choice, setChoice] = useState<Choice>();
  const remote = folder ? 'Folder' : 'Server';
  const [draft, setDraft] = useState<Partial<Collection>>({});
  const [previewing, setPreviewing] = useState(false);
  const manualFiles = review.versions.filter(({ deviceTarget }) => deviceTarget === undefined);
  const missingManualEdits = choice === 'edit' && manualFiles.some(({ file }) => draft[file] === undefined);
  const selection: ConflictChoice | undefined = choice && (choice === 'edit' ? { kind: choice, contents: draft } : { kind: choice });
  const target = previewing && selection ? resolutionTarget(review, selection) : undefined;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, [trigger]);

  useEffect(() => {
    dialog.current?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [previewing]);

  function option(value: Choice, title: string) {
    return (
      <label className="conflict-option">
        <input type="radio" name="conflict-choice" checked={choice === value} disabled={saving} onChange={() => setChoice(value)} />
        {title}
      </label>
    );
  }

  return (
    <dialog ref={dialog} className="conflict-dialog" aria-labelledby="conflict-title" onCancel={(event) => {
      event.preventDefault();
      if (!saving) close();
    }}>
      <form className="editor conflict-form" onSubmit={(event) => {
        event.preventDefault();
        if (!selection || missingManualEdits || saving) return;
        if (previewing) apply(selection);
        else setPreviewing(true);
      }}>
        <h2 id="conflict-title" ref={title} tabIndex={-1}>{previewing ? `Review ${folder ? 'folder' : 'WebDAV'} resolution` : `Resolve ${folder ? 'folder' : 'WebDAV'} conflict`}</h2>
        {review.uncertainMove && <p>The source was already removed. Check for the item in the destination and other lists before choosing what to keep.</p>}
        {target ? <>
          {review.versions.map(({ file, server }) => {
            const result = target[file]!;
            return <section key={file} className="conflict-file">
              <h3>{file}</h3>
              {!server && <p>This file will be restored {folder ? 'in the folder' : 'on the server'}.</p>}
              {choice === 'server' && result !== server?.text && <p>This change reverses an interrupted write.</p>}
              {server || result ? <ChangeSummary before={server?.text ?? ''} after={result} /> : null}
              <details>
                <summary>Full result</summary>
                <pre>{result || '(empty)'}</pre>
              </details>
            </section>;
          })}
        </> : <>
          {review.versions.map(({ file, base, local, server }) => (
            <section key={file} className="conflict-file">
              <h3>{file}</h3>
              <div className="conflict-sides">
                <div><h4>This device</h4><ChangeSummary before={base} after={local} /></div>
                <div><h4>{remote}</h4>{server ? <ChangeSummary before={base} after={server.text} /> : <p>File is missing.</p>}</div>
              </div>
              <details>
                <summary>Full versions</summary>
                <dl className="sync-versions">
                  <dt>This device</dt><dd><pre>{local || '(empty)'}</pre></dd>
                  <dt>{remote}</dt><dd><pre>{server ? server.text || '(empty)' : '(file missing)'}</pre></dd>
                  <dt>Last common version</dt><dd><pre>{base || '(empty)'}</pre></dd>
                </dl>
              </details>
            </section>
          ))}
          <fieldset>
            <legend>Choose a version</legend>
            {!review.uncertainMove && !manualFiles.length && option('device', 'This device')}
            {review.serverTargets && option('server', remote)}
            {option('edit', 'Edit and merge')}
            {review.duplicate && option('both', 'Keep both')}
          </fieldset>
          {manualFiles.length > 0 && <p>Use Edit and merge to combine the changes in {manualFiles.map(({ file }) => file).join(', ')}.</p>}
          {!review.uncertainMove && !manualFiles.length && !review.serverTargets && <p>Use Edit and merge to review the interrupted write or restore the missing file.</p>}
          {choice === 'both' && <p>The {remote.toLowerCase()} record keeps its ID. The device record becomes a separate action with a new ID.</p>}
          {choice === 'edit' && review.versions.map(({ file, server, deviceTarget }) => (
            <section key={file} className="conflict-file">
              <label>
                Result for {file}
                <textarea rows={5} value={draft[file] ?? deviceTarget ?? server?.text ?? ''} disabled={saving} onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDraft((current) => ({ ...current, [file]: value }));
                }} />
              </label>
              {deviceTarget === undefined && draft[file] === undefined && server && (
                <button type="button" className="text-button" disabled={saving}
                  onClick={() => setDraft((current) => ({ ...current, [file]: server.text }))}>
                  Use {remote.toLowerCase()} text for {file}
                </button>
              )}
            </section>
          ))}
        </>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="record-controls">
          <button type="submit" className="primary" disabled={!choice || missingManualEdits || saving}>{previewing ? (saving ? 'Applying…' : 'Apply resolution') : 'Review result'}</button>
          {previewing && <button type="button" className="text-button" disabled={saving} onClick={() => setPreviewing(false)}>Back to choices</button>}
          <button type="button" className="text-button" disabled={saving} onClick={close}>Close</button>
        </div>
      </form>
    </dialog>
  );
}
