// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';

export function DeleteViewDialog({ name, cancel, remove }: {
  name: string;
  cancel: () => void;
  remove: () => Promise<boolean | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (!await remove()) setFailed(true);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <CompactDialog title="Delete view?" busy={busy} onCancel={cancel}>
    <p>Delete <strong>{name}</strong>? Items stay in their lists.</p>
    {failed && <p className="error" role="alert">The view could not be deleted. Try again.</p>}
    <div className="record-controls">
      <button type="button" className="text-button" data-android-back autoFocus disabled={busy} onClick={cancel}>Cancel</button>
      <button type="button" className="primary danger-button" disabled={busy} onClick={() => void confirm()}>Delete view</button>
    </div>
  </CompactDialog>;
}
