// SPDX-License-Identifier: MIT
import type { AttachmentListing, TextCondition, TextResponse } from '../application/checklists.ts';
import type { StagedAttachment } from '../core/models/attachments.ts';
import { collectionFiles } from '../core/models/document.ts';
import type { DavAccount, DavCredentials, DavResponse, DavTransport } from '../sync/webdav/types.ts';
import { contextsPath, customViewsPath } from '../sync/webdav/types.ts';
import { invokeStoragePlugin } from './nativeStorage.ts';

const native = <T>(payload: Record<string, unknown>) => invokeStoragePlugin<T>(payload, 'Could not reach WebDAV.');

export async function savedDavAccount(): Promise<DavAccount | null> {
  const result = await native<Partial<DavAccount>>({ action: 'account' });
  return result.endpoint ? { endpoint: result.endpoint, username: result.username ?? '' } : null;
}

export const prepareDavAccount = (details: DavCredentials) => native<DavAccount>({ ...details, action: 'prepare' });

type DavFolderResponse = DavResponse & { folders?: string[] };
const reservedFolders = new Set<string>([...collectionFiles, contextsPath, '.gtd']);

export async function browseDavFolders(path: string): Promise<DavFolderResponse> {
  const { endpoint, username } = await native<DavAccount>({ action: 'browse_endpoint', path });
  const request = { action: 'browse_folders', path, expected: endpoint, expectedUser: username };
  const { createDavClient, DavHttpError } = await import('@plaindo/dav-core');
  let received: DavFolderResponse | undefined;
  const dav = createDavClient(endpoint, {
    fetch: async (_url, init) => {
      received = await native<DavFolderResponse>({ ...request, body: init?.body });
      return new Response(received.text ?? null, { status: received.status });
    },
  });
  try {
    const folders = (await dav.list(endpoint)).flatMap(({ url, collection }) => {
      if (!collection) return [];
      const name = decodeURIComponent(new URL(url).pathname.replace(/\/$/u, '').split('/').at(-1) ?? '');
      if (!name || name === '.' || name === '..' || /[/\\\u0000-\u001F\u007F]/u.test(name)) return [];
      const childPath = path ? `${path}/${name}` : name;
      if (!path && (reservedFolders.has(name.toLowerCase()) || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(name))) return [];
      return [childPath];
    });
    return { status: 207, folders: folders.sort((a, b) => {
      const first = a.toLowerCase();
      const second = b.toLowerCase();
      return first < second ? -1 : first > second ? 1 : 0;
    }) };
  } catch (error) {
    if (received?.folders) return { status: received.status, folders: received.folders };
    if (received?.status === 207) {
      // Some providers omit the parent row or report unreadable members. Keep their existing picker behavior.
      if (!received.text || /<!DOCTYPE|<!ENTITY/iu.test(received.text)) throw error;
      return native<DavFolderResponse>(request);
    }
    if (error instanceof DavHttpError) return { status: error.status };
    throw error;
  }
}

export async function createDavFolder(path: string, folder: string): Promise<DavResponse & { path: string }> {
  const { endpoint, username } = await native<DavAccount>({ action: 'browse_endpoint', path });
  const { createDavClient } = await import('@plaindo/dav-core');
  let created: (DavResponse & { path: string }) | undefined;
  const dav = createDavClient(endpoint, {
    headers: { 'If-None-Match': '*' },
    fetch: async (_url, init) => {
      created = await native<DavResponse & { path: string }>({
        action: 'create_folder', path, folder, expected: endpoint, expectedUser: username,
        method: init?.method, create: new Headers(init?.headers).get('If-None-Match') === '*',
      });
      return new Response(null, { status: created.status });
    },
  });
  await dav.makeCollection(new URL(encodeURIComponent(folder) + '/', endpoint).href);
  if (!created) throw new Error('The server did not confirm the new folder.');
  return created;
}
export const selectDavFolder = (path: string) => native<DavAccount>({ action: 'select_folder', path });
export const saveDavAccount = () => native<DavAccount>({ action: 'save' });
export const disconnectDavAccount = () => native<void>({ action: 'disconnect' });
/** Native storage checks that each request still belongs to the selected connection. */
export function davTransport(candidate: boolean, expected: DavAccount): DavTransport {
  const connection = { action: 'request', candidate, expected: expected.endpoint, expectedUser: expected.username };
  return async (request) => {
    const { createDavClient, DavHttpError } = await import('@plaindo/dav-core');
    let received: DavResponse | undefined;
    const dav = createDavClient(expected.endpoint, {
      headers: request.method === 'GET' && request.etag ? { 'If-None-Match': request.etag } : undefined,
      fetch: async (_url, init) => {
        const headers = new Headers(init?.headers);
        received = await native<DavResponse>({
          ...connection, method: init?.method, body: init?.body,
          ...(request.method === 'PUT' ? {
            file: request.file, create: headers.get('If-None-Match') === '*', etag: headers.get('If-Match') ?? undefined,
          } : request.method === 'GET' ? {
            file: request.file, parallelRead: request.parallelRead, etag: headers.get('If-None-Match') ?? undefined,
          } : request.method === 'MKCOL' ? { file: request.file } : {}),
        });
        const { status, text, etag } = received;
        // Native storage already decoded the text and reports invalid UTF-8 separately.
        return new Response(request.method === 'PROPFIND' ? text ?? null : null, { status, headers: etag ? { ETag: etag } : undefined });
      },
    });
    if (request.method === 'GET' || request.method === 'MKCOL') {
      const url = new URL(request.file + (request.method === 'MKCOL' ? '/' : ''), expected.endpoint).href;
      const result = request.method === 'GET' ? await dav.get(url) : await dav.makeCollection(url);
      return received ?? { status: result.status };
    }
    if (request.method === 'PUT') {
      const url = new URL(request.file, expected.endpoint).href;
      const contentType = request.file === customViewsPath ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
      const response = 'create' in request ? await dav.create(url, request.body, contentType)
        : await dav.update(url, request.body, contentType, request.etag);
      return { status: response.status, etag: response.headers.get('ETag') ?? undefined };
    }
    try {
      const { collection, etag } = await dav.stat(expected.endpoint);
      return { status: 207, collection, etag };
    } catch (error) {
      if (error instanceof DavHttpError) return { status: error.status };
      throw error;
    }
  };
}

/**
 * Files in the collection: linked files, imports and checklists. With `local`, the collection is the
 * folder on this device (account.endpoint is its Android tree URI) and needs no connection.
 */
export function davAttachments(account: DavAccount, connected: boolean, local = false) {
  const request = <T>(action: string, fields: Record<string, unknown> = {}) =>
    native<T>({ ...fields, action, url: account.endpoint, username: account.username, online: local || connected, local });
  const resource = (path: string) => new URL(path.split('/').map(encodeURIComponent).join('/'), account.endpoint).href;
  const client = async (send: typeof fetch) =>
    (await import('@plaindo/dav-core')).createDavClient(account.endpoint, { fetch: send });
  return {
    list: (path: string) => request<AttachmentListing>('attachment_list', { path }),
    pick: () => request<{ file?: StagedAttachment }>('attachment_pick'),
    stageSharedFile: (shareId: string, id: string) => request<{ file: StagedAttachment }>('share_stage', { shareId, id }),
    discard: (id: string) => request<void>('attachment_discard', { id }),
    copy: (path: string) => request<{ file: StagedAttachment }>('attachment_copy', { path }),
    access: (path: string, id: string | undefined, open: boolean) =>
      request<{ status: 'fresh' | 'cached' | 'pending' | 'missing' | 'removed' }>('attachment_access', { path, id, open }),
    destinationExists: async (path: string) => {
      if (local) return (await request<{ exists: boolean }>('attachment_exists', { path })).exists;
      const dav = await client(async (_url, init) => {
        const { status } = await request<DavResponse>('attachment_exists', { path, method: init?.method });
        return new Response(null, { status });
      });
      const url = resource(path);
      const head = await dav.head(url);
      const { status } = head.status === 405 || head.status === 501 ? await dav.get(url) : head;
      if (status === 404) return false;
      if ([200, 204, 301, 302, 307, 308].includes(status)) return true;
      if (status === 401) throw new Error('Reconnect to WebDAV to access this file.');
      if (status === 403) throw new Error('This WebDAV account does not have permission for that file or folder.');
      throw new Error(`WebDAV file request returned HTTP ${status}.`);
    },
    upload: async (id: string, path: string, recovering: boolean) =>
      (await request<{ result: 'saved' | 'collision' }>('attachment_upload', { id, path, recovering })).result,
    readText: (path: string) => request<TextResponse>('text_read', { path }),
    writeText: (path: string, body: string, condition: TextCondition) =>
      request<TextResponse>('text_write', { path, body, ...'etag' in condition ? { etag: condition.etag } : { create: true } }),
    deleteText: async (path: string, etag: string) => {
      if (local) return request<TextResponse>('text_delete', { path, etag });
      const dav = await client(async (_url, init) => {
        const match = new Headers(init?.headers).get('If-Match');
        const { status } = await request<TextResponse>('text_delete', { path, etag: match });
        return new Response(null, { status });
      });
      const { status } = await dav.remove(resource(path), etag);
      return { status };
    },
  };
}

export type AttachmentService = ReturnType<typeof davAttachments>;
