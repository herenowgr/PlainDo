// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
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

  // Limit comparison work for large files. The full versions remain available.
  const width = newLines.length + 1;
  const cells = (oldLines.length + 1) * width;
  if (cells > 250_000) return undefined;

  const matches = new Uint32Array(cells);
  for (let row = oldLines.length - 1; row >= 0; row--) {
    for (let column = newLines.length - 1; column >= 0; column--) {
      const index = row * width + column;
      matches[index] = oldLines[row] === newLines[column] ? 1 + matches[index + width + 1]
        : Math.max(matches[index + width], matches[index + 1]);
    }
  }

  const removed: string[] = [];
  const added: string[] = [];
  let row = 0;
  let column = 0;
  while (row < oldLines.length && column < newLines.length) {
    const index = row * width + column;
    if (oldLines[row] === newLines[column]) {
      row++;
      column++;
    } else if (matches[index + width] >= matches[index + 1]) {
      removed.push(oldLines[row++]);
    } else {
      added.push(newLines[column++]);
    }
  }
  return { removed: removed.concat(oldLines.slice(row)), added: added.concat(newLines.slice(column)) };
}
