// SPDX-License-Identifier: MIT
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import { appendLine } from './collectionEdits.ts';

function descriptionText(value: string): string {
  const description = value.trim();
  if (!description || /[\r\n]/u.test(description)) {
    throw new Error('Enter a description on one line.');
  }
  return description;
}

/** The record Quick Capture writes: tags and fields in the text keep their meaning. */
export function inboxRecord(value: string, today: string): string {
  if (!isCalendarDate(today)) throw new Error('Invalid creation date.');
  const description = descriptionText(value);
  // A leading (A) is a priority and goes before the creation date (BF-24).
  const priority = /^\([A-Z]\)\s+/u.exec(description)?.[0];
  return priority ? `${priority.trim()} ${today} ${description.slice(priority.length)}` : `${today} ${description}`;
}

export function captureInInbox(collection: Collection, value: string, today: string): Collection {
  return { ...collection, 'inbox.txt': appendLine(collection['inbox.txt'], inboxRecord(value, today)) };
}
