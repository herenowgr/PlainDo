// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, File, Folder } from 'lucide-react';
import { attachmentPath, fileLinkForPath } from '../../core/models/attachments.ts';
import type { AttachmentEntry } from '../../core/models/attachments.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { metadataValues } from '../../core/rules/nextActions.ts';
import type { AttachmentService } from '../../platform/webdav.ts';

export function DesktopReference({ service, records, moveFile }: {
  service: AttachmentService;
  records: LocatedRecord[];
  moveFile: (source: string, destination?: string) => Promise<void>;
}) {
  const [directory, setDirectory] = useState('files');
  const [entries, setEntries] = useState<AttachmentEntry[]>();
  const [renaming, setRenaming] = useState<{ path: string; name: string }>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [revision, setRevision] = useState(0);
  const attemptedRecovery = useRef(false);

  useEffect(() => {
    let active = true;
    void service.list(directory).then(({ entries }) => {
      if (active) setEntries(entries.slice().sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path)));
    }).catch((failure) => { if (active) setProblem(message(failure)); });
    return () => { active = false; };
  }, [service, directory, revision]);

  useEffect(() => {
    if (attemptedRecovery.current) return;
    attemptedRecovery.current = true;
    void moveFile('').then(() => setRevision((value) => value + 1)).catch((failure) => setProblem(message(failure)));
  }, [moveFile]);

  function browse(path: string) {
    setDirectory(path);
    setEntries(undefined);
    setRenaming(undefined);
    setProblem('');
  }

  return <section className="desktop-reference" aria-label="Files">
    {directory !== 'files' && <button type="button" className="text-button desktop-back" onClick={() => browse(directory.slice(0, directory.lastIndexOf('/')))}>
      <ChevronLeft aria-hidden size="1em" /> {directory}
    </button>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {!entries && !problem && <p role="status">Opening files…</p>}
    {entries?.length === 0 && <p className="quiet-text">No files in this folder.</p>}
    {entries?.map(({ path, directory: isFolder }) => {
      const name = path.split('/').at(-1) ?? path;
      const links = isFolder ? 0 : records.filter((row) => metadataValues(row, 'file').some((value) => attachmentPath(value) === path)).length;
      return <div key={path} className="desktop-file-row">
        <button type="button" className="list-link" onClick={() => {
          if (isFolder) browse(path);
          else void service.access(path, undefined, true).then(({ status }) => {
            if (status === 'missing') setProblem('This file is missing from the collection.');
          }).catch((failure) => setProblem(message(failure)));
        }}><span className="list-name">{isFolder ? <Folder aria-hidden size="1.05em" /> : <File aria-hidden size="1.05em" />}{name}</span>
          {isFolder ? <ChevronRight aria-hidden size="1em" /> : <small>{links} {links === 1 ? 'link' : 'links'}</small>}
        </button>
        {!isFolder && <button type="button" className="desktop-plain-button" disabled={busy}
          aria-expanded={renaming?.path === path} onClick={() => { setProblem(''); setRenaming({ path, name }); }}>Rename file</button>}
        {renaming?.path === path && <form className="desktop-file-form" onSubmit={(event) => {
          event.preventDefault();
          const value = renaming.name.trim();
          const destination = value.startsWith('files/') ? value : `${directory}/${value}`;
          if (!value || !fileLinkForPath(destination) || destination === path) { setProblem('Choose a different file name or destination.'); return; }
          setProblem('');
          setBusy(true);
          void moveFile(path, destination).then(() => {
            setRenaming(undefined);
            setRevision((value) => value + 1);
          }).catch((failure) => setProblem(message(failure))).finally(() => setBusy(false));
        }}>
          <label>File name or path<input value={renaming.name} required autoFocus disabled={busy}
            onChange={(event) => setRenaming({ path, name: event.currentTarget.value })} /></label>
          <button type="submit" className="primary" disabled={busy}>Save</button>
          <button type="button" className="desktop-plain-button" disabled={busy} onClick={() => setRenaming(undefined)}>Cancel</button>
        </form>}
      </div>;
    })}
  </section>;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'The file could not be updated.';
}
