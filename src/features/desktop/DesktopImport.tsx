// SPDX-License-Identifier: MIT
import { useDesktopDrop } from '../inbox/useCaptureIntake.ts';
import { useEffect, useRef, useState } from 'react';

export function DesktopImport({ onImport }: { onImport: (paths?: string[]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const callback = useRef(onImport);
  const button = useRef<HTMLButtonElement>(null);
  const importing = useRef(false);
  useEffect(() => { callback.current = onImport; }, [onImport]);

  async function importFiles(paths?: string[]) {
    if (importing.current) return;
    importing.current = true;
    setBusy(true);
    try { await callback.current(paths); }
    finally { importing.current = false; setBusy(false); }
  }

  useDesktopDrop(button, importFiles, setOver);

  return <button ref={button} className="text-button desktop-import" type="button" data-drop-over={over || undefined}
    disabled={busy} onClick={() => void importFiles()}>
    {busy ? 'Importing…' : <>Import file <small>· or drop here</small></>}
  </button>;
}
