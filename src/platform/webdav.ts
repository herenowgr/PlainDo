// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { TextCondition, TextResponse } from '../application/checklists.ts';
import type { AttachmentEntry, StagedAttachment } from '../core/models/attachments.ts';
import type { DavAccount, DavCredentials, DavResponse, DavTransport } from '../sync/webdav/types.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';

const native = <T>(payload: Record<string, unknown>) => invokeStoragePlugin<T>(payload, 'Could not reach WebDAV.');

export async function savedDavAccount(): Promise<DavAccount | null> {
  const result = await native<Partial<DavAccount>>({ action: 'account' });
  return result.endpoint ? { endpoint: result.endpoint, username: result.username ?? '' } : null;
}

export const prepareDavAccount = (details: DavCredentials) => native<DavAccount>({ ...details, action: 'prepare' });
export const browseDavFolders = (path: string) => native<DavResponse & { folders?: string[] }>({ action: 'browse_folders', path });
export const createDavFolder = (path: string, folder: string) =>
  native<DavResponse & { path: string }>({ action: 'create_folder', path, folder });
export const selectDavFolder = (path: string) => native<DavAccount>({ action: 'select_folder', path });
export const saveDavAccount = () => native<DavAccount>({ action: 'save' });
export const disconnectDavAccount = () => native<void>({ action: 'disconnect' });
/** With `expected`, the native layer refuses the request unless the active connection is that collection. */
export const davTransport = (candidate = false, expected?: DavAccount): DavTransport =>
  (request) => native<DavResponse>({ ...request, action: 'request', candidate,
    ...expected ? { expected: expected.endpoint, expectedUser: expected.username } : {} });

/**
 * Files in the collection: linked files, imports and checklists. With `local`, the collection is the
 * folder on this device (account.endpoint is its Android tree URI) and needs no connection.
 */
export function davAttachments(account: DavAccount, connected: boolean, local = false) {
  const request = <T>(action: string, fields: Record<string, unknown> = {}) =>
    native<T>({ ...fields, action, url: account.endpoint, username: account.username, online: local || connected, local });
  return {
    list: (path: string) => request<{ entries: AttachmentEntry[]; cached: boolean }>('attachment_list', { path }),
    pick: () => request<{ file?: StagedAttachment }>('attachment_pick'),
    stageSharedFile: (shareId: string, id: string) => request<{ file: StagedAttachment }>('share_stage', { shareId, id }),
    discard: (id: string) => request<void>('attachment_discard', { id }),
    copy: (path: string) => request<{ file: StagedAttachment }>('attachment_copy', { path }),
    access: (path: string, id: string | undefined, open: boolean) =>
      request<{ status: 'fresh' | 'cached' | 'pending' | 'missing' | 'removed' }>('attachment_access', { path, id, open }),
    destinationExists: async (path: string) => (await request<{ exists: boolean }>('attachment_exists', { path })).exists,
    upload: async (id: string, path: string, recovering: boolean) =>
      (await request<{ result: 'saved' | 'collision' }>('attachment_upload', { id, path, recovering })).result,
    readText: (path: string) => request<TextResponse>('text_read', { path }),
    writeText: (path: string, body: string, condition: TextCondition) =>
      request<TextResponse>('text_write', { path, body, ...'etag' in condition ? { etag: condition.etag } : { create: true } }),
    deleteText: (path: string, etag: string) => request<TextResponse>('text_delete', { path, etag }),
  };
}

export type AttachmentService = ReturnType<typeof davAttachments>;
