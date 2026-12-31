// SPDX-License-Identifier: MIT
import type { StagedAttachment } from '@plaindo/gtdtxt-core/models/attachments';
import type { DavAccount, DavRequest, DavResponse, DavTransport } from '../sync/webdav/types.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';
import { isDesktop } from './windows.ts';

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
export const openThunderbirdMessage = (messageId: string) =>
  invokeStoragePlugin<void>({ action: 'open_thunderbird_message', messageId }, 'Thunderbird could not be opened.');

/** The PlainDo Capture Helper on this computer, and its MailCraft connection when the helper supports it. */
export type MailCraftStatus = { helper: 'missing' | 'outdated' } | { helper: 'ready'; open: boolean; shortcut: string | null; collection?: string | null };
const mailCraft = <T>(operation: 'status' | 'on' | 'off' | 'open' | 'choose', args: string[] = []) =>
  invokeStoragePlugin<T>({ action: 'mailcraft', operation, args }, 'The PlainDo Capture Helper did not answer.');
export const mailCraftStatus = () => mailCraft<MailCraftStatus>('status');
export const chooseMailCraftFolder = () => mailCraft<MailCraftStatus>('choose');
/** Adds the shortcut that saves the selected email, or changes its keys. */
export const connectMailCraft = (keys?: string) => mailCraft<MailCraftStatus>('on', keys ? [keys] : []);
export const disconnectMailCraft = () => mailCraft<MailCraftStatus>('off');
export const openMailCraftMessage = async (messageId: string, title: string) => {
  const { helper } = await mailCraft<{ helper: string }>('open', [messageId, title]);
  if (helper !== 'ready') throw new Error('Set up MailCraft in Settings → Add-ons first.');
};
export const saveFolder = async (endpoint: string) => account(await native<Partial<FolderAccount>>({ action: 'folder_save', url: endpoint }))!;
export const preflightFolderWrite = (url: string, files: readonly string[]) => native<void>({ action: 'folder_preflight', url, files });
export const sameDesktopFile = (url: string, from: string, path: string) =>
  native<boolean>({ action: 'attachment_same_file', url, from, path });
export const finishDesktopFileMove = (url: string, move: { from: string; to: string; id: string }) =>
  native<void>({ ...move, url, action: 'attachment_finish_move' });
export const stageDesktopFile = (source: string) => native<{ file: StagedAttachment }>({ action: 'attachment_stage_path', source });
export const folderStamp = (url: string) => native<string>({ action: 'folder_stamp', url });
export const forgetFolder = () => native<void>({ action: 'folder_forget' });
/** Reads and writes the collection folder with the same requests as WebDAV. */
export const folderTransport = (candidate?: string, expected?: DavAccount): DavTransport => Object.assign(
  (request: DavRequest) => native<DavResponse>({ ...request, action: 'folder_request', url: candidate, expected: expected?.endpoint }),
  { localFolder: true as const },
  isDesktop && expected ? { checkWritable: (files: readonly string[]) => preflightFolderWrite(expected.endpoint, files) } : {});

export function folderName(folder: FolderAccount | DavAccount) {
  if ('name' in folder && folder.name) return folder.name;
  try {
    const id = decodeURIComponent(folder.endpoint.split('/tree/')[1] ?? folder.endpoint);
    return id.split(':').at(-1) || id;
  } catch { return folder.endpoint; }
}
