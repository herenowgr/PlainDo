// SPDX-License-Identifier: MIT
import { diffArrays } from 'diff';

export function summarizeTextChanges(before: string, after: string) {
  const lines = (text: string) => {
    const content = text.replace(/^\uFEFF/u, '').replace(/\r\n|\r/gu, '\n');
    return content ? content.replace(/\n$/u, '').split('\n') : [];
  };
  const original = lines(before);
  const revised = lines(after);
  let start = 0;
  while (start < original.length && start < revised.length && original[start] === revised[start]) start++;
  let oldEnd = original.length;
  let newEnd = revised.length;
  while (oldEnd > start && newEnd > start && original[oldEnd - 1] === revised[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const oldLines = original.slice(start, oldEnd);
  const newLines = revised.slice(start, newEnd);
  if (!oldLines.length || !newLines.length) return { removed: oldLines, added: newLines };

  // Keep the existing preview cutoff based on the unmatched line ranges.
  if ((oldLines.length + 1) * (newLines.length + 1) > 250_000) return undefined;

  const removed: string[] = [];
  const added: string[] = [];
  for (const change of diffArrays(oldLines, newLines)) {
    if (change.removed) {
      for (const line of change.value) removed.push(line);
    } else if (change.added) {
      for (const line of change.value) added.push(line);
    }
  }
  return { removed, added };
}
