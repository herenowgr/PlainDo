// SPDX-License-Identifier: MIT
import type { StagedAttachment } from '@plaindo/gtdtxt-core/models/attachments';
import { mailReference } from '../application/mailReference.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';

const native = <T>(payload: Record<string, unknown>) => invokeStoragePlugin<T>(payload, 'Could not reach WebDAV.');

export const isAndroidApp = import.meta.env?.TAURI_ENV_PLATFORM === 'android' || import.meta.env?.MODE === 'android-preview';
export const androidMailReference = (description: string) => isAndroidApp ? mailReference(description) : undefined;
export const androidMailTitle = (description: string) => androidMailReference(description)?.title ?? description;

export type SharedDraft = {
  id: string; text: string; files: StagedAttachment[]; unavailable: number; textTruncated: boolean;
  subject?: string;
};
export type AndroidShortcut = 'new' | 'next' | 'calendar' | 'launcher' | 'search' | 'record' |
  // Opened from the home screen widgets.
  'write' | 'inbox' | 'overdue' | 'projects' | 'followUps' | 'review' | `view:${string}`;
export const androidEntries = () => native<{ drafts: SharedDraft[]; shortcut?: AndroidShortcut; problem?: string }>({ action: 'share_entries' });
export const removeSharedDraft = (shareId: string) => native<void>({ action: 'share_remove', shareId });

/** Opens a web or mail link in the system app, outside the app's WebView. */
export const openExternalLink = (url: string) => native<void>({ action: 'open_external', url });

declare global {
  interface Window { plainDoBack?: () => boolean }
}
