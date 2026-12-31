// SPDX-License-Identifier: MIT
import { leaveForm } from '../../application/unsavedChanges.ts';
import { SharedCapture } from './SharedCapture.tsx';
import { list } from './page.ts';
import { CaptureForm } from './CaptureForm.tsx';
import type { CollectionShell } from './useCollectionShell.ts';

export function CapturePage({ model }: { model: CollectionShell['capture'] }) {
  const { page, navigate, setCaptureDestination, capture, sharedEdits, rememberShare, discardShared, saveShared } = model;
  return <>
    {page.kind === 'capture' && (
      <CaptureForm key={page.from} from={page.from} onCancel={() => leaveForm(() => navigate(list(page.from)))} onDestination={setCaptureDestination}
        onSave={(value, destination) => capture(page.from, value, destination)}
        onDetails={(draft) => navigate({ kind: 'editor', from: page.from, destination: 'inbox.txt', draft })} />
    )}
    {page.kind === 'share' && <SharedCapture key={page.draft.id} draft={page.draft} footer={model.editorFooter} confirm={page.confirmDiscard}
      edits={sharedEdits.get(page.draft.id)} onBack={(edits) => {
        rememberShare(page.draft.id, edits);
        navigate(list(page.from));
      }} onDiscard={() => discardShared(page)}
      onSave={(description, links, destination, progress) => saveShared(page, description, links, destination, progress)} />}
  </>;
}
