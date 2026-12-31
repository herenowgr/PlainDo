// SPDX-License-Identifier: MIT
import { useState } from 'react';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';
import type { ListPage } from './page.ts';
import { readListSort, saveListSort } from './listSort.ts';

export type ListOptions = Partial<Record<ListPage, ViewFilters>>;

function savedListOptions(): ListOptions {
  return Object.fromEntries(Object.entries(readListSort()).map(([name, sort]) => [name, { sort }]));
}

export function useListOptions(resetArchiveLimit: () => void) {
  const [listOptions, setListOptions] = useState<ListOptions>(savedListOptions);
  const [contextFilters, setContextFilters] = useState<Record<string, ViewFilters>>({});
  const [uncoveredProjectsOnly, setUncoveredProjectsOnly] = useState(false);

  function reloadListSort() {
    // The filters in use stay. Only the saved sorting can change.
    const saved: ListOptions = savedListOptions();
    setListOptions((current) => ({ ...current, ...Object.fromEntries(Object.entries(saved).map(([name, options]) =>
      [name, { ...current[name as ListPage], ...options }])) }));
  }

  function updateListOptions(name: ListPage, options: ViewFilters) {
    if (name === 'done.txt') resetArchiveLimit();
    const next = { ...listOptions, [name]: options };
    setListOptions(next);
    try { saveListSort(Object.fromEntries(Object.entries(next).map(([key, value]) => [key, value.sort]))); }
    catch { /* List options remain available for the current session. */ }
  }

  return { listOptions, setListOptions, updateListOptions, reloadListSort,
    contextFilters, setContextFilters, uncoveredProjectsOnly, setUncoveredProjectsOnly };
}
