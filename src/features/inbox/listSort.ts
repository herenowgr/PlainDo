// SPDX-License-Identifier: MIT
import { listNames } from '../../application/recordEditor.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { isViewSort } from '../../core/rules/views.ts';
import type { ViewFilters } from '../../core/rules/views.ts';

export type ListSort = Record<string, NonNullable<ViewFilters['sort']>>;

// Kept from the NineLists name on purpose, so existing installs keep their sort choices.
const sortStorageKey = 'ninelists.list-sort.v1';
export const sortedLists: Readonly<Record<string, string>> = {
  'Next Actions': 'Next Actions', ...Object.fromEntries(collectionFiles.map((file) => [file, file === 'todo.txt' ? 'All Actions' : listNames[file]])),
};

export function readListSort(): ListSort {
  try {
    const saved: Record<string, unknown> = JSON.parse(localStorage.getItem(sortStorageKey) ?? '{}');
    return Object.fromEntries(Object.keys(sortedLists).flatMap((name) => {
      const sort = saved?.[name];
      return isViewSort(sort) ? [[name, sort]] : [];
    }));
  } catch { return {}; }
}

export function saveListSort(sort: Record<string, ViewFilters['sort']>) {
  localStorage.setItem(sortStorageKey, JSON.stringify(sort));
}
