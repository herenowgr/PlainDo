// SPDX-License-Identifier: MIT
import { contextsFile } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';

export type DavAccount = { endpoint: string; username: string };
export type DavCredentials = { url: string; folder: string; username: string; password: string };
export type RemoteFile = { text: string; etag: string };
export type RemoteCollection = Record<CollectionFile, RemoteFile>;
// Matches the Android DAV adapter's read limit for text files.
const maximumTextBytes = 10 * 1024 * 1024;
export const fitsTextLimit = (text: string) => text.length <= maximumTextBytes &&
  (text.length <= maximumTextBytes / 3 || new TextEncoder().encode(text).byteLength <= maximumTextBytes);
export const customViewsPath = '.gtd/views.json';
export const contextsPath = contextsFile;
/** Written into the collection folder when a first connection finds files that need fixing. */
export const importReportPath = 'plaindo-import-errors.txt';
export type DavFile = CollectionFile | typeof customViewsPath | typeof contextsPath | typeof importReportPath;

export type DavRequest =
  | { method: 'PROPFIND' }
  | { method: 'MKCOL'; file: '.gtd' }
  | { method: 'GET'; file: DavFile; etag?: string; parallelRead?: true }
  | ({ method: 'PUT'; file: DavFile | `.plaindo-probe-${string}`; body: string } & ({ create: true } | { etag: string }));

/** malformed: the file is not valid UTF-8, so no text is returned. */
export type DavResponse = { status: number; text?: string; etag?: string; collection?: boolean; malformed?: boolean };
export type DavTransport = ((request: DavRequest) => Promise<DavResponse>) & {
  localFolder?: true;
  /** Rejects with the file and the reason when one of these existing lists cannot be replaced. For a folder on this computer. */
  checkWritable?: (files: readonly CollectionFile[]) => Promise<void>;
};

export type DavWrite = { file: CollectionFile; observed: RemoteFile; target: string };
export type DavPlan = {
  operation: number; writes: DavWrite[]; uncertainSource?: CollectionFile;
  /** An earlier plan of this operation may already have reached the server. */
  resumed?: true;
};
/** The last copy of a list that disappeared from the collection folder, kept until the user restores or dismisses it. */
export type DeletedList = {
  file: CollectionFile; text: string;
  /** Saved before the new empty file was requested. The sync has not confirmed yet that the list was replaced. */
  creating?: true;
};
export type ResolutionWrite = { file: CollectionFile; observed: RemoteFile | null; target: string };
type DavResolution = { operations: number[]; writes: ResolutionWrite[] };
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
  deletedLists?: DeletedList[];
  /** This server refused a write made with an outdated version tag. */
  conditionalWrites?: true;
  /** Second versions left by a folder sync program that the user was already told about. */
  conflictCopies?: string[];
};

export { isStrongEtag } from '../etag.ts';
