// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, File, Folder } from 'lucide-react';
import { fileLinkForPath } from '@plaindo/gtdtxt-core/models/attachments';
import type { AttachmentEntry } from '@plaindo/gtdtxt-core/models/attachments';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { attachmentLinkCounts } from '../../application/attachmentDeletion.ts';
import type { AttachmentService } from '../../platform/webdav.ts';

export function DesktopReference({ service, endpoint, records, moveFile }: {
  endpoint: string;
  service: AttachmentService;
  records: LocatedRecord[];
  moveFile: (source: string, destination?: string) => Promise<void>;
}) {
  const [directory, setDirectory] = useState('files');
  const [entries, setEntries] = useState<(AttachmentEntry & { links: number })[]>();
  const [renaming, setRenaming] = useState<{ path: string; name: string }>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [revision, setRevision] = useState(0);
  const attemptedRecovery = useRef(false);

  useEffect(() => {
    let active = true;
    void service.list(directory).then(async ({ entries }) => {
      if (!active) return;
      const files = entries.filter(entry => !entry.directory).map(entry => entry.path);
      const counts = await attachmentLinkCounts(records, files, endpoint, service.sameFile);
      if (active) setEntries(entries.map(entry => ({ ...entry, links: counts.get(entry.path) ?? 0 }))
        .sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path)));
    }).catch((failure) => { if (active) setProblem(message(failure)); });
    return () => { active = false; };
  }, [service, directory, revision, records, endpoint]);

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
    {entries?.map(({ path, directory: isFolder, links }) => {
      const name = path.split('/').at(-1) ?? path;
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
