// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { contextsFile } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';

export type DavAccount = { endpoint: string; username: string };
export type DavCredentials = { url: string; folder: string; username: string; password: string };
export type RemoteFile = { text: string; etag: string };
export type RemoteCollection = Record<CollectionFile, RemoteFile>;
export const customViewsPath = '.gtd/views.json';
export const contextsPath = contextsFile;
/** Written into the collection folder when a first connection finds files that need fixing. */
export const importReportPath = 'plaindo-import-errors.txt';
export type DavFile = CollectionFile | typeof customViewsPath | typeof contextsPath | typeof importReportPath;

export type DavRequest =
  | { method: 'PROPFIND' }
  | { method: 'MKCOL'; file: '.gtd' }
  | { method: 'GET'; file: DavFile; etag?: string; parallelRead?: true }
  | ({ method: 'PUT'; file: DavFile; body: string } & ({ create: true } | { etag: string }));

/** malformed: the file is not valid UTF-8, so no text is returned. */
export type DavResponse = { status: number; text?: string; etag?: string; collection?: boolean; malformed?: boolean };
export type DavTransport = (request: DavRequest) => Promise<DavResponse>;

export type DavWrite = { file: CollectionFile; observed: RemoteFile; target: string };
export type DavPlan = { operation: number; writes: DavWrite[]; uncertainSource?: CollectionFile };
export type ResolutionWrite = { file: CollectionFile; observed: RemoteFile | null; target: string };
export type DavResolution = { operations: number[]; writes: ResolutionWrite[] };
export type DavConflict = {
  file: CollectionFile;
  base: string;
  local: string;
  server: string | null;
  uncertainMove?: true;
};
export type DavState = {
  account: DavAccount;
  files: RemoteCollection;
  plan?: DavPlan;
  parked?: DavPlan[];
  resolution?: DavResolution;
  conflict?: DavConflict;
  lastSync?: string;
  /** Messages the user must see once, such as a list deleted outside the app. */
  notices?: string[];
};

export { isStrongEtag } from '../etag.ts';
