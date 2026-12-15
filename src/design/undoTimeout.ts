// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke, isTauri } from '@tauri-apps/api/core';

// DS-UNDO-01: the Undo notice stays five seconds, like a long Material snackbar.
// Android's "Time to take action" setting can lengthen it, and TalkBack users get at least ten seconds.
export const undoNoticeBase = 5_000;
export const undoNoticeTalkBack = 10_000;

let timeout = undoNoticeBase;

function refresh() {
  if (!isTauri()) return;
  void invoke<number>('undo_notice_timeout', { base: undoNoticeBase, talkBackMinimum: undoNoticeTalkBack })
    .then((value) => { if (Number.isFinite(value) && value >= undoNoticeBase) timeout = value; })
    .catch(() => undefined);
}

refresh();
// TalkBack and the accessibility timeout can change while the app is in the background.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

export function undoNoticeTimeout(): number {
  return timeout;
}
