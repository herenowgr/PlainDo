// SPDX-License-Identifier: MIT
import { collectionFiles } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { isStrongEtag } from '../etag.ts';
import { checkCollection, importReport } from './importCheck.ts';
import { importReportPath } from './types.ts';
import type { DavFile, DavResponse, DavTransport, RemoteCollection, RemoteFile } from './types.ts';

export class DavError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** The file exists but is not valid UTF-8 text. */
class UnreadableTextError extends DavError {}

export function requireSuccess(response: DavResponse): void {
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 401) throw new DavError('Check your WebDAV username and password.', 401);
  if (response.status === 403) throw new DavError('The account does not have permission for this collection.', 403);
  if (response.status >= 300 && response.status < 400) throw new DavError('Use the final WebDAV collection URL.', response.status);
  throw new DavError(`The WebDAV server returned HTTP ${response.status}.`, response.status);
}

async function refusesOutdatedWrites(transport: DavTransport): Promise<boolean> {
  if (transport.localFolder) return true;
  // A server ignoring If-Match can only create an empty, disposable file.
  const { status } = await transport({
    method: 'PUT', file: `.plaindo-probe-${crypto.randomUUID()}`, body: '', etag: '"plaindo-outdated-version"',
  });
  if (status >= 200 && status < 300) {
    throw new DavError('This WebDAV server does not check file versions (If-Match), so changes from another device could be overwritten. ' +
      'PlainDo sent none of your changes. They stay on this device. Use a server that supports conditional writes.');
  }
  // Some providers forbid or hide dotfiles. Retry their probe on the next sync.
  if (status === 403 || status === 404) return false;
  if (status !== 412) {
    throw new DavError(`Could not verify WebDAV file versions (HTTP ${status}). Changes stay on this device. Try Sync now again.`, status);
  }
  return true;
}

export function conditionalWriteProbe(transport: DavTransport) {
  let result: Promise<boolean> | undefined;
  return () => result ??= refusesOutdatedWrites(transport);
}

export async function checkSettingsWrite(store: JournalStore, snapshot: JournalDocument, probe: () => Promise<boolean>) {
  if (!snapshot.webdav || snapshot.webdav.conditionalWrites || !await probe()) return snapshot.revision;
  const next = advanceJournal(snapshot, { webdav: { ...snapshot.webdav, conditionalWrites: true } });
  const result = await store.compareAndWrite(snapshot.revision, next);
  return result.saved ? next.revision : undefined;
}

export const rawLines = (text: string) => parseDocument(text).lines.map(({ raw }) => raw);

export async function fetchFile(transport: DavTransport, file: DavFile, known?: RemoteFile): Promise<RemoteFile | null> {
  let response: DavResponse;
  try {
    response = await transport({ method: 'GET', file, etag: known?.etag });
    if (response.status !== 404 && !(known && response.status === 304)) requireSuccess(response);
  } catch (reason) {
    const detail = reason instanceof Error ? reason.message : 'The file could not be read.';
    throw new DavError(`Could not read ${file}. ${detail}`, reason instanceof DavError ? reason.status : undefined);
  }
  if (known && response.status === 304) return known;
  if (response.status === 404) return null;
  if (response.status !== 200) throw new DavError(`The server returned HTTP ${response.status} instead of the contents of ${file}.`, response.status);
  if (response.malformed) throw new UnreadableTextError(`${file} is not valid UTF-8 text.`);
  if (typeof response.text !== 'string') throw new DavError(`The server did not return valid text for ${file}.`);
  const weak = response.etag?.startsWith('W/');
  if (!isStrongEtag(response.etag)) {
    const problem = weak ? 'a weak ETag' : !response.etag ? 'no ETag' : 'an invalid ETag';
    throw new DavError(`The server returned ${problem} for ${file}. A strong ETag is required to sync safely.`);
  }
  return { text: response.text, etag: response.etag };
}

/** Each batch settles before the caller can validate the result or start writing. */
export async function* readListFiles(transport: DavTransport, names: readonly CollectionFile[],
  known?: Partial<Record<CollectionFile, RemoteFile | null>>,
  observed?: ReadonlyMap<CollectionFile, RemoteFile | null>,
) {
  const parallelRead: DavTransport = (request) => transport(request.method === 'GET' ? { ...request, parallelRead: true } : request);
  const batchSize = 3;
  for (let start = 0; start < names.length; start += batchSize) {
    const batch = names.slice(start, start + batchSize);
    const results = await Promise.allSettled(batch.map((file) => observed?.get(file) ?? fetchFile(parallelRead, file, known?.[file] ?? undefined)));
    for (const [index, result] of results.entries()) yield { file: batch[index], result };
  }
}

export async function inspectCollection(transport: DavTransport, { allowRecordProblems = false } = {}) {
  const response = await transport({ method: 'PROPFIND' });
  requireSuccess(response);
  if (response.status !== 207 || !response.collection) throw new DavError('The selected URL is not a WebDAV collection.');
  const files: Partial<RemoteCollection> = {};
  const missing: CollectionFile[] = [];
  const unreadable: CollectionFile[] = [];
  for await (const { file, result } of readListFiles(transport, collectionFiles)) {
    if (result.status === 'rejected') {
      if (!(result.reason instanceof UnreadableTextError)) throw result.reason;
      unreadable.push(file);
      continue;
    }
    if (result.value) files[file] = result.value;
    else missing.push(file);
  }
  const problems = checkCollection(Object.fromEntries(Object.entries(files).map(([file, { text }]) => [file, text])), unreadable);
  const errors = problems.filter(({ warning }) => !warning);
  if (unreadable.length || (!allowRecordProblems && errors.length)) {
    // A report may be written for a blocked import. The lists are never modified here.
    const where = [...new Set(errors.map(({ file }) => file))].join(', ');
    const saved = await saveImportReport(transport, importReport(problems));
    if (allowRecordProblems) {
      throw new DavError(`Could not read ${unreadable.join(', ')} as UTF-8. Save the affected files as UTF-8, then try this folder again.` +
        (saved ? ` Details are in ${importReportPath} in the same folder.` : ''));
    }
    throw new DavError(`PlainDo did not import this collection: ${errors.length === 1 ? 'one problem' : `${errors.length} problems`} in ${where}. ` +
      (saved ? `What to fix is listed in ${importReportPath} in the same folder. Fix the files, then choose the folder again.`
        : `The list of fixes could not be saved in the folder. Fix the files, then choose the folder again.`));
  }
  return { files, missing, warnings: problems };
}

async function saveImportReport(transport: DavTransport, body: string) {
  try {
    const existing = await transport({ method: 'GET', file: importReportPath });
    const write = await transport(existing.status === 200 && isStrongEtag(existing.etag)
      ? { method: 'PUT', file: importReportPath, body, etag: existing.etag }
      : { method: 'PUT', file: importReportPath, body, create: true });
    return write.status >= 200 && write.status < 300;
  } catch { return false; }
}

export async function initializeCollection(transport: DavTransport, inspection: Awaited<ReturnType<typeof inspectCollection>>, create: boolean) {
  if (inspection.missing.length && !create) throw new DavError('Confirm creation of the missing standard files.');
  const files = { ...inspection.files };
  for (const file of inspection.missing) {
    const result = await transport({ method: 'PUT', file, create: true, body: '' });
    // Another client may have created this file after inspection.
    if (result.status !== 412) requireSuccess(result);
    // A strong ETag on a successful creation identifies the bytes just sent (RFC 9110 §9.3.4).
    if (result.status === 201 && isStrongEtag(result.etag)) {
      files[file] = { text: '', etag: result.etag };
      continue;
    }
    const saved = await fetchFile(transport, file);
    if (!saved) throw new DavError(`The server did not confirm ${file}.`);
    files[file] = saved;
  }
  return files as RemoteCollection;
}
