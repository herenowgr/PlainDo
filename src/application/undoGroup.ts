// SPDX-License-Identifier: MIT
import type { PreviewState } from '../repository/previewCollection.ts';

type Undo = NonNullable<PreviewState['undo']>;
type Snapshot = Pick<Undo, 'collection' | 'occurrences' | 'ticklerHold'>;

// DS-UNDO-02: while the Undo notice is visible, the same kind of action joins it,
// so one Undo reverses all of them. Another kind of action starts a new notice.
export function groupedUndo(previous: Undo | null | undefined, visible: boolean, before: Snapshot, kind: string): Undo {
  if (visible && previous && !previous.activated && (previous.kind ?? previous.message) === kind) {
    const count = (previous.count ?? 1) + 1;
    return {
      collection: previous.collection, occurrences: previous.occurrences, ticklerHold: previous.ticklerHold,
      kind, count, message: groupedMessage(kind, count),
    };
  }
  return { ...before, kind, count: 1, message: kind };
}

const plural: [RegExp, (count: number, rest: string) => string][] = [
  [/^Item deleted$/, (n) => `${n} items deleted`],
  [/^Project deleted$/, (n) => `${n} projects deleted`],
  [/^Item updated$/, (n) => `${n} items updated`],
  [/^Restored to (.+)$/, (n, list) => `${n} items restored to ${list}`],
  [/^Added as a new action to (.+)$/, (n, list) => `${n} items added as new actions to ${list}`],
  [/^Closed item archived$/, (n) => `${n} closed items archived`],
  [/^Completed$/, (n) => `${n} items completed`],
  [/^Reopened$/, (n) => `${n} items reopened`],
  [/^Completed and archived$/, (n) => `${n} items completed and archived`],
  [/^Cancelled and archived$/, (n) => `${n} items cancelled and archived`],
  [/^Completed · next occurrence created$/, (n) => `${n} items completed · next occurrences created`],
  [/^Moved to (.+)$/, (n, list) => `${n} items moved to ${list}`],
  [/^Added to (.+)$/, (n, list) => `${n} items added to ${list}`],
];

export function groupedMessage(kind: string, count: number): string {
  if (count <= 1) return kind;
  for (const [pattern, text] of plural) {
    const match = pattern.exec(kind);
    if (match) return text(count, match[1] ?? '');
  }
  return `${kind} (${count})`;
}
