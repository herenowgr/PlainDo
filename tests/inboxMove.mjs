// SPDX-License-Identifier: MIT
import { draftRecordLine, saveRecord } from '../src/application/recordEditor.ts';

export function moveInboxAction(collection, selection, draft) {
  return saveRecord(collection, {
    destination: 'todo.txt',
    source: { ...selection, file: 'inbox.txt' },
    raw: draftRecordLine(selection.raw, draft.description, { t: draft.threshold }, undefined, 'inbox.txt'),
    removeIncompatible: draft.removeIncompatible,
  });
}
