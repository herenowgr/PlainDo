// SPDX-License-Identifier: MIT
import type { StagedAttachment } from '../core/models/attachments.ts';
import type { DavAccount, DavResponse, DavTransport } from '../sync/webdav/types.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';

export type FolderAccount = DavAccount & { name?: string };

const native = <T>(payload: Record<string, unknown>) =>
  invokeStoragePlugin<T>(payload, 'The folder on this device could not be opened.');

const account = (result: Partial<FolderAccount>): FolderAccount | null =>
  result.endpoint ? { endpoint: result.endpoint, username: '', name: result.name } : null;

export const savedFolder = async () => account(await native<Partial<FolderAccount>>({ action: 'folder_account' }));
/** Opens the system folder picker. Resolves to null when the user closes it. */
export const pickFolder = async () => account(await native<Partial<FolderAccount>>({ action: 'folder_pick' }));
export const pickExternalLocation = async (directory: boolean) =>
  (await native<{ path?: string }>({ action: 'external_location_pick', directory })).path;
export const openExternalLocation = (path: string) => native<void>({ action: 'external_location_open', path });
export const openDesktopLink = (url: string) => invokeStoragePlugin<void>({ action: 'open_external', url }, 'The link could not be opened.');
export const saveFolder = async (endpoint: string) => account(await native<Partial<FolderAccount>>({ action: 'folder_save', url: endpoint }))!;
export const preflightFolderWrite = (url: string, files: readonly string[]) => native<void>({ action: 'folder_preflight', url, files });
export const finishDesktopFileMove = (url: string, move: { from: string; to: string; id: string }) =>
  native<void>({ ...move, url, action: 'attachment_finish_move' });
export const stageDesktopFile = (source: string) => native<{ file: StagedAttachment }>({ action: 'attachment_stage_path', source });
export const folderStamp = (url: string) => native<string>({ action: 'folder_stamp', url });
export const forgetFolder = () => native<void>({ action: 'folder_forget' });
/** Reads and writes the collection folder with the same requests as WebDAV. */
export const folderTransport = (candidate?: string, expected?: DavAccount): DavTransport =>
  (request) => native<DavResponse>({ ...request, action: 'folder_request', url: candidate, expected: expected?.endpoint });

export function folderName(folder: FolderAccount | DavAccount) {
  if ('name' in folder && folder.name) return folder.name;
  try {
    const id = decodeURIComponent(folder.endpoint.split('/tree/')[1] ?? folder.endpoint);
    return id.split(':').at(-1) || id;
  } catch { return folder.endpoint; }
}
