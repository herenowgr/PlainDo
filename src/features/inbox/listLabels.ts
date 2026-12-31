// SPDX-License-Identifier: MIT
import { Archive, Bell, BookOpen, Bookmark, Compass, Folder, Hourglass, Inbox, ListChecks } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { listNames } from '../../application/recordEditor.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import type { ListPage } from './page.ts';

export const listIcons: Record<CollectionFile, LucideIcon> = {
  'inbox.txt': Inbox,
  'todo.txt': ListChecks,
  'projects.txt': Folder,
  'waitingfor.txt': Hourglass,
  'somedaymaybe.txt': Bookmark,
  'ticklers.txt': Bell,
  'reference.txt': BookOpen,
  'horizons.txt': Compass,
  'done.txt': Archive,
};

export function listTitle(name: Exclude<ListPage, 'Home'>): string {
  if (name === 'Next Actions') return name;
  return name === 'todo.txt' ? 'All Actions' : listNames[name];
}
