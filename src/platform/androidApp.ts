// SPDX-License-Identifier: MIT
import type { StagedAttachment } from '../core/models/attachments.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';

const native = <T>(payload: Record<string, unknown>) => invokeStoragePlugin<T>(payload, 'Could not reach WebDAV.');

export type SharedDraft = { id: string; text: string; files: StagedAttachment[]; unavailable: number; textTruncated: boolean };
export type AndroidShortcut = 'new' | 'next' | 'calendar' | 'search' | 'record' |
  // Opened from the home screen widgets.
  'write' | 'inbox' | 'overdue' | 'projects' | 'followUps' | 'review' | `view:${string}`;
export const androidEntries = () => native<{ drafts: SharedDraft[]; shortcut?: AndroidShortcut; problem?: string }>({ action: 'share_entries' });
export const removeSharedDraft = (shareId: string) => native<void>({ action: 'share_remove', shareId });

/** Opens a web or mail link in the system app, outside the app's WebView. */
export const openExternalLink = (url: string) => native<void>({ action: 'open_external', url });

declare global {
  interface Window { plainDoBack?: () => boolean }
}
