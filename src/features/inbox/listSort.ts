// SPDX-License-Identifier: MIT
import { collectionFiles } from '../../core/models/document.ts';
import { isViewSort } from '@plaindo/gtdtxt-core/rules/views';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';

export type ListSort = Record<string, NonNullable<ViewFilters['sort']>>;

// Kept from the NineLists name on purpose, so existing installs keep their sort choices.
const sortStorageKey = 'ninelists.list-sort.v1';
export const sortedListKeys = ['Next Actions', ...collectionFiles] as const;

export function readListSort(): ListSort {
  try {
    const saved: Record<string, unknown> = JSON.parse(localStorage.getItem(sortStorageKey) ?? '{}');
    return Object.fromEntries(sortedListKeys.flatMap((name) => {
      const sort = saved?.[name];
      return isViewSort(sort) ? [[name, sort]] : [];
    }));
  } catch { return {}; }
}

export function saveListSort(sort: Record<string, ViewFilters['sort']>) {
  localStorage.setItem(sortStorageKey, JSON.stringify(sort));
}
