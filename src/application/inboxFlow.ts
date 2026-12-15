// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { Collection } from '../core/models/collection.ts';
import { isCalendarDate } from '../core/models/collection.ts';
import { draftRecordLine, saveRecord } from './recordEditor.ts';
import { appendLine } from './collectionEdits.ts';

export interface InboxSelection {
  line: number;
  raw: string;
}

export interface ActionDraft {
  description: string;
  threshold: string;
  removeIncompatible: boolean;
}

function descriptionText(value: string): string {
  const description = value.trim();
  if (!description || /[\r\n]/u.test(description)) {
    throw new Error('Enter a description on one line.');
  }
  return description;
}

export function captureInInbox(collection: Collection, value: string, today: string): Collection {
  if (!isCalendarDate(today)) throw new Error('Invalid creation date.');
  const description = descriptionText(value);
  // A leading (A) is a priority and goes before the creation date (BF-24).
  const priority = /^\([A-Z]\)\s+/u.exec(description)?.[0];
  const raw = priority ? `${priority.trim()} ${today} ${description.slice(priority.length)}` : `${today} ${description}`;
  return { ...collection, 'inbox.txt': appendLine(collection['inbox.txt'], raw) };
}

export function moveInboxAction(
  collection: Collection,
  selection: InboxSelection,
  draft: ActionDraft,
): Collection {
  return saveRecord(collection, {
    destination: 'todo.txt',
    source: { ...selection, file: 'inbox.txt' },
    raw: draftRecordLine(selection.raw, draft.description, { t: draft.threshold }),
    removeIncompatible: draft.removeIncompatible,
  });
}
