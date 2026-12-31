// SPDX-License-Identifier: MIT
import { Folder } from 'lucide-react';
import type { Destination } from '../../application/storageSetup.ts';
import { CollectionDiagnostics } from './CollectionDiagnostics.tsx';

/** Explains what choosing a destination does before anything is written. */
export function DestinationConfirmation({ name, plan, inspection, busy, confirm, back, reviewRecords = false }: {
  name: string; plan: Destination['plan']; inspection: Destination['inspection']; busy: boolean; confirm: () => void; back: () => void; reviewRecords?: boolean;
}) {
  const missing = inspection.missing.length;
  return (
    <div className="folder-navigation-header webdav-folder-confirmation" aria-busy={busy}>
      <p className="webdav-confirmation-path">
        <Folder aria-hidden size={20} /> <span>{name}</span>
      </p>
      {plan === 'copy' && <p>This folder has no lists yet. PlainDo will copy your current lists, views and contexts here.</p>}
      {plan === 'open' && <p>This folder already has lists. PlainDo will open them as they are. Nothing is merged, and your current lists stay saved on this device.</p>}
      {reviewRecords && inspection.warnings.length > 0 && <>
        <p>These lists can be opened as written. Review the diagnostics here or correct the items from Home after opening.</p>
        <CollectionDiagnostics problems={inspection.warnings} />
      </>}
      {plan !== 'copy' && missing > 0 && <details>
        <summary>{missing === 1 ? '1 missing file' : `${missing} missing files`}</summary>
        <ul>{inspection.missing.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
      </details>}
      <div className="webdav-folder-actions">
        <button type="button" className="text-button" disabled={busy} onClick={back}>Back</button>
        <button type="button" className="primary" disabled={busy} onClick={confirm}>
          {plan === 'copy' ? busy ? 'Copying lists…' : 'Copy lists here'
            : plan === 'open' ? busy ? 'Opening lists…' : 'Open existing lists'
            : busy ? 'Creating files…' : 'Create missing files'}
        </button>
      </div>
    </div>
  );
}
