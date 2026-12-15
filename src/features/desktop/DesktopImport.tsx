// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { getCurrentWebview } from '@tauri-apps/api/webview';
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

  useEffect(() => {
    let active = true;
    const listening = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active) return;
      if (payload.type === 'leave') { setOver(false); return; }
      const { x, y } = payload.position;
      const target = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
      const applies = !!target && !!button.current?.contains(target);
      setOver(applies && payload.type !== 'drop');
      if (applies && payload.type === 'drop' && payload.paths.length) void importFiles(payload.paths);
    });
    void listening.catch(() => undefined);
    return () => { active = false; void listening.then((unlisten) => unlisten()).catch(() => undefined); };
  }, []);

  return <button ref={button} className="text-button desktop-import" type="button" data-drop-over={over || undefined}
    disabled={busy} onClick={() => void importFiles()}>
    {busy ? 'Importing…' : <>Import file <small>· or drop here</small></>}
  </button>;
}
