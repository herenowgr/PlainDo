// SPDX-License-Identifier: MIT
const completionKey = 'plaindo.completion';

export function archiveOnCompletion() {
  try { return localStorage.getItem(completionKey) === 'archive'; }
  catch { return false; }
}

export function saveArchiveOnCompletion(archive: boolean) {
  localStorage.setItem(completionKey, archive ? 'archive' : 'keep');
}
