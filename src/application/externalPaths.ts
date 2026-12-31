// SPDX-License-Identifier: MIT
import { editExternalLocations, externalLocation } from './attachments.ts';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { parseDocument, parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { metadataToken } from '@plaindo/gtdtxt-core/parser/tokens';
import type { MetadataToken } from '@plaindo/gtdtxt-core/parser/tokens';
import { rewriteTokens } from '@plaindo/gtdtxt-core/serializer/recordText';
import { serializeDocument } from '@plaindo/gtdtxt-core/serializer/serializeDocument';

export const pathOriginField = 'plaindo-path-origin';
type PathSystem = 'windows' | 'linux' | 'macos' | 'android';
type PathOrigin = PathSystem | null;

export function pathSystem(value: unknown): PathSystem | undefined {
  if (value === 'windows' || value === 'linux' || value === 'macos' || value === 'android') return value;
}

export function originEntry(token: MetadataToken | null) {
  if (token?.key !== pathOriginField) return undefined;
  const match = /^1:([^:]+):(\S+)$/u.exec(token.value);
  const system = pathSystem(match?.[1]);
  // The value after the system is the stored path token, including percent escapes.
  if (system && match) return { system, path: match[2] };
}

export function externalPathOrigins(metadata: readonly MetadataToken[]) {
  const origins = new Map<string, PathOrigin>();
  for (const token of metadata) {
    const entry = originEntry(token);
    if (!entry) continue;
    const previous = origins.get(entry.path);
    origins.set(entry.path, previous === undefined || previous === entry.system ? entry.system : null);
  }
  return origins;
}

function windowsAbsolutePath(path: string) {
  if (/^[a-z]:\/[^:]*$/iu.test(path)) return true;
  const unc = /^\/\/([^/:]+)\/([^/:]+)(?:\/[^:]*)?$/u.exec(path);
  return !!unc && !/^[.?]$/u.test(unc[1]);
}

export function describeExternalPath(value: string, origin: PathOrigin | undefined, host: PathSystem | undefined, hasOpener: boolean):
  { kind: 'invalid' } | { kind: 'open' | 'other-system' | 'unverified'; location: string } {
  const location = externalLocation(value);
  if (!location) return { kind: 'invalid' };
  const windowsPath = windowsAbsolutePath(location);
  const source = origin === undefined && windowsPath ? 'windows' : origin;
  const compatible = source === 'windows' ? windowsPath : location.startsWith('/');
  if (source && source === host && compatible && hasOpener) return { kind: 'open', location };
  if (!hasOpener || source && source !== host) return { kind: 'other-system', location };
  return { kind: 'unverified', location };
}

function externalPathValues(raw: string) {
  return new Set(parseRecord(raw)?.metadata.filter(({ key }) => key === 'path').map(({ value }) => value));
}

/** The last part of an external path. A drive or a share without a folder keeps its whole path. */
export function externalPathName(location: string) {
  const name = location.replace(/\/+$/u, '').split('/').at(-1);
  return !name || /^[a-z]:$/iu.test(name) ? externalPathText(location) : name;
}

/** The path as its own system writes it. */
export const externalPathText = (location: string) => windowsAbsolutePath(location) ? location.replaceAll('/', '\\') : location;

export function removeObsoletePathOrigins(previous: string, next: string) {
  if (!next.includes(pathOriginField + ':')) return next;
  const before = externalPathValues(previous);
  const after = externalPathValues(next);
  return rewriteTokens(next, (token) => {
    const entry = originEntry(metadataToken(token));
    return entry && before.has(entry.path) && !after.has(entry.path) ? null : token;
  });
}

export function editExternalPaths(raw: string, removed: readonly number[], added: readonly string[], system?: PathSystem) {
  if (!removed.length && !added.length) return raw;
  const next = removeObsoletePathOrigins(raw, editExternalLocations(raw, removed, added));
  if (!system || !added.length) return next;

  const addedPaths = new Set(added);
  const withoutPreviousOrigins = rewriteTokens(next, (token) => {
    const entry = originEntry(metadataToken(token));
    return entry && addedPaths.has(entry.path) ? null : token;
  });
  const body = withoutPreviousOrigins.trimEnd();
  const origins = [...addedPaths].map((path) => pathOriginField + ':1:' + system + ':' + path);
  return [body, ...origins].join(' ') + withoutPreviousOrigins.slice(body.length);
}

/** Removes one external link of a record. The file itself stays. */
export function removeExternalPath(collection: Collection, row: LocatedRecord, index: number): Collection {
  const document = parseDocument(collection[row.file]);
  const line = document.lines[row.line];
  if (!line || line.raw !== row.raw) throw new Error('This link changed. Open the record again.');
  document.lines[row.line] = { ...line, raw: editExternalPaths(line.raw, [index], []) };
  return { ...collection, [row.file]: serializeDocument(document) };
}
