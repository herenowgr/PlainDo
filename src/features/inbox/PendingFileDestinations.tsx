// SPDX-License-Identifier: MIT
import { useContext, useState } from 'react';
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { AttachmentsContext,ImportDestination } from './Attachments.tsx';

export function PendingFileDestinations() {
  const context = useContext(AttachmentsContext);
  const [editing, setEditing] = useState<{ id: string; trigger: HTMLButtonElement }>();
  if (!context) return null;
  const collisions = context.uploads.filter(({ state }) => state === 'collision');
  if (!collisions.length) return null;
  return <section aria-label="Files needing a destination">
    {collisions.map((upload) => {
      const currentPath = attachmentPath(upload.path) ?? upload.path;
      return <div key={upload.id} className="attachment-panel">
        <p><code>{currentPath}</code> is already occupied.</p>
        <button type="button" className="text-button" onClick={(event) => setEditing({ id: upload.id, trigger: event.currentTarget })}>Choose new destination</button>
        {editing?.id === upload.id && <ImportDestination service={context.service} initialName={currentPath.slice(currentPath.lastIndexOf('/') + 1)}
          initialFolder={currentPath.slice(0, Math.max(0, currentPath.lastIndexOf('/')))} occupied={context.occupied()}
          trigger={editing.trigger} resolving
          onChoose={async (path) => {
            if (!await context.redirect(upload.id, path)) throw new Error('The destination could not be saved. Check the path and try again.');
            setEditing(undefined);
          }}
          onCancel={() => setEditing(undefined)} />}
      </div>;
    })}
  </section>;
}
