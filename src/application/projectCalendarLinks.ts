// SPDX-License-Identifier: MIT
// Collection-owned Project ↔ Calendar links: version-1 operation codec and offline projection.
// Each change is one immutable JSON file `.gtd/project-calendar-links/<operation-uuid>.json`.
// This module is pure. Transports list, read and create the files. Journals keep pending operations.
// Nothing here writes GTD.txt, contacts a provider or deletes a file.
//
// Considered: JSON Schema validators (ajv, zod). The schema is small, the App ships neither library,
// and the rules below also need date validation and cross-operation checks. The Core record ID and
// calendar date validators are reused.
import { isCalendarDate } from '../core/models/collection.ts';
import { validRecordId } from '../core/rules/relationships.ts';

export const projectCalendarLinksDirectory = '.gtd/project-calendar-links';
export const projectCalendarLinkVersion = 1;
export const maxLinkOperationBytes = 16 * 1024;
export const maxLinkOperations = 4096;
export const maxRemovedAdditions = 128;
const maxProjectIdLength = 32;
const maxSourceKeyLength = 160;
const maxUidBytes = 512;
const maxTitleLength = 256;
const maxCalendarLabelLength = 128;
const maxRevision = 2 ** 31 - 1;

export const linkSourceKinds = ['caldav', 'android', 'local'] as const;
export type LinkSourceKind = (typeof linkSourceKinds)[number];
export const linkSnapshotStates = ['confirmed', 'cancelled', 'missing'] as const;
export type LinkSnapshotState = (typeof linkSnapshotStates)[number];

// `key` is opaque: a versioned digest for CalDAV, an installation-scoped key for device calendars.
export interface LinkSource { kind: LinkSourceKind; key: string }
// Original recurrence identity (RECURRENCE-ID); `null` for a non-recurring event.
export type LinkOccurrence =
  | null
  | { kind: 'date'; value: string } // YYYY-MM-DD
  | { kind: 'floating'; value: string } // YYYY-MM-DDTHH:MM:SS
  | { kind: 'utc'; value: string }; // YYYY-MM-DDTHH:MM:SSZ
// `start` and `end` share one time form; `end` is exclusive. `checkedAt` is a UTC instant.
export interface LinkSnapshot {
  title: string; calendar: string; start: string; end: string; checkedAt: string; state: LinkSnapshotState;
}
export interface LinkAddition { source: LinkSource; uid: string; occurrence: LinkOccurrence; snapshot: LinkSnapshot }
export interface LinkRefresh { addition: string; revision: number; snapshot: LinkSnapshot }
export interface ProjectCalendarLinkOperation {
  version: 1; project: string; add?: LinkAddition; remove?: string[]; refresh?: LinkRefresh;
}
export interface LinkOperationRecord { id: string; operation: ProjectCalendarLinkOperation }
export interface EncodedLinkOperation extends LinkOperationRecord { path: string; text: string }

export type LinkDecodeReason =
  | 'filename' | 'too-large' | 'encoding' | 'json' | 'unsupported-version' | 'invalid';
export type LinkDecodeResult =
  | ({ ok: true } & LinkOperationRecord)
  | { ok: false; name: string; reason: LinkDecodeReason; field?: string };

export type LinkIssue =
  | { kind: 'ignored-file'; name: string; reason: LinkDecodeReason; field?: string }
  | { kind: 'conflicting-copy'; id: string }
  | { kind: 'duplicate-listing'; id: string }
  | { kind: 'listing-limit'; dropped: string[] }
  | { kind: 'remove-project-mismatch'; operation: string; addition: string }
  | { kind: 'refresh-project-mismatch'; operation: string; addition: string }
  | { kind: 'refresh-not-device-scoped'; operation: string; addition: string }
  | { kind: 'refresh-inactive'; operation: string; addition: string }
  | { kind: 'refresh-awaiting-addition'; operation: string; addition: string }
  | { kind: 'refresh-revision-conflict'; addition: string; revision: number; operations: string[] };

export interface ProjectedCalendarLink {
  identity: string;
  project: string;
  source: LinkSource;
  deviceScoped: boolean;
  uid: string;
  occurrence: LinkOccurrence;
  // Every active addition for this identity. An unlink lists exactly these as observed.
  additions: string[];
  snapshot: LinkSnapshot;
  // Addition and refresh revision (0 = the addition's own snapshot) that supplied `snapshot`.
  snapshotFrom: { addition: string; revision: number; operation: string };
}
export interface ProjectCalendarLinkProjection { links: ProjectedCalendarLink[]; issues: LinkIssue[] }

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const filenamePattern = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/u;
// No `/`, `@` or whitespace: a URL, account or credential cannot be stored as a key.
const sourceKeyPattern = /^[A-Za-z0-9._~:-]+$/u;
const controlPattern = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|\p{Cs}/u;
const datePattern = /^\d{4}-\d{2}-\d{2}$/u;
const floatingPattern = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/u;
const utcPattern = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/u;
const encoder = new TextEncoder();
const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

export function isLinkOperationId(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

export function linkOperationPath(id: string): string {
  if (!isLinkOperationId(id)) throw new Error('Invalid link operation ID.');
  return `${projectCalendarLinksDirectory}/${id}.json`;
}

// The operation UUID for a listed filename, or undefined for any other directory entry.
export function linkOperationIdFromFilename(name: string): string | undefined {
  return filenamePattern.exec(name)?.[1];
}

export function newLinkOperationId(): string {
  return crypto.randomUUID();
}

class ShapeError extends Error {
  readonly field: string;
  constructor(field: string) { super(`Invalid ${field}.`); this.field = field; }
}

function object(value: unknown, field: string, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ShapeError(field);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new ShapeError(`${field}.${key}`);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max || controlPattern.test(value)) {
    throw new ShapeError(field);
  }
  return value;
}

type TimeForm = 'date' | 'floating' | 'utc';
function timeForm(value: string): TimeForm | undefined {
  if (datePattern.test(value)) return isCalendarDate(value) ? 'date' : undefined;
  const match = floatingPattern.exec(value) ?? utcPattern.exec(value);
  if (!match || !isCalendarDate(match[1])) return undefined;
  return value.endsWith('Z') ? 'utc' : 'floating';
}

function decodeSource(value: unknown): LinkSource {
  const source = object(value, 'add.source', ['kind', 'key']);
  if (!linkSourceKinds.includes(source.kind as LinkSourceKind)) throw new ShapeError('add.source.kind');
  const key = text(source.key, 'add.source.key', 1, maxSourceKeyLength);
  if (!sourceKeyPattern.test(key)) throw new ShapeError('add.source.key');
  return { kind: source.kind as LinkSourceKind, key };
}

function decodeOccurrence(value: unknown): LinkOccurrence {
  if (value === null) return null;
  const occurrence = object(value, 'add.occurrence', ['kind', 'value']);
  const kind = occurrence.kind;
  if (kind !== 'date' && kind !== 'floating' && kind !== 'utc') throw new ShapeError('add.occurrence.kind');
  if (typeof occurrence.value !== 'string' || timeForm(occurrence.value) !== kind) throw new ShapeError('add.occurrence.value');
  return { kind, value: occurrence.value };
}

function decodeSnapshot(value: unknown, field: string): LinkSnapshot {
  const snapshot = object(value, field, ['title', 'calendar', 'start', 'end', 'checkedAt', 'state']);
  const title = text(snapshot.title, `${field}.title`, 0, maxTitleLength);
  const calendar = text(snapshot.calendar, `${field}.calendar`, 0, maxCalendarLabelLength);
  const start = text(snapshot.start, `${field}.start`, 1, 20);
  const end = text(snapshot.end, `${field}.end`, 1, 20);
  const form = timeForm(start);
  if (!form) throw new ShapeError(`${field}.start`);
  if (timeForm(end) !== form || (form === 'date' ? end <= start : end < start)) throw new ShapeError(`${field}.end`);
  const checkedAt = text(snapshot.checkedAt, `${field}.checkedAt`, 1, 20);
  if (timeForm(checkedAt) !== 'utc') throw new ShapeError(`${field}.checkedAt`);
  if (!linkSnapshotStates.includes(snapshot.state as LinkSnapshotState)) throw new ShapeError(`${field}.state`);
  return { title, calendar, start, end, checkedAt, state: snapshot.state as LinkSnapshotState };
}

function decodeShape(id: string, value: unknown): ProjectCalendarLinkOperation {
  const root = object(value, 'operation', ['version', 'project', 'add', 'remove', 'refresh']);
  const project = text(root.project, 'project', 2, maxProjectIdLength);
  if (!validRecordId(project)) throw new ShapeError('project');
  const operation: ProjectCalendarLinkOperation = { version: 1, project };
  if (hasOwn(root, 'add')) {
    const add = object(root.add, 'add', ['source', 'uid', 'occurrence', 'snapshot']);
    const uid = text(add.uid, 'add.uid', 1, maxUidBytes);
    if (uid.trim() !== uid || encoder.encode(uid).length > maxUidBytes) throw new ShapeError('add.uid');
    if (!hasOwn(add, 'occurrence')) throw new ShapeError('add.occurrence');
    operation.add = {
      source: decodeSource(add.source), uid, occurrence: decodeOccurrence(add.occurrence),
      snapshot: decodeSnapshot(add.snapshot, 'add.snapshot'),
    };
  }
  if (hasOwn(root, 'remove')) {
    const remove = root.remove;
    if (!Array.isArray(remove) || !remove.length || remove.length > maxRemovedAdditions ||
      !remove.every((item) => isLinkOperationId(item) && item !== id) || new Set(remove).size !== remove.length) {
      throw new ShapeError('remove');
    }
    operation.remove = [...remove as string[]].sort();
  }
  if (hasOwn(root, 'refresh')) {
    const refresh = object(root.refresh, 'refresh', ['addition', 'revision', 'snapshot']);
    if (!isLinkOperationId(refresh.addition) || refresh.addition === id) throw new ShapeError('refresh.addition');
    const revision = refresh.revision;
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > maxRevision) {
      throw new ShapeError('refresh.revision');
    }
    if (operation.remove?.includes(refresh.addition)) throw new ShapeError('refresh.addition');
    operation.refresh = { addition: refresh.addition, revision, snapshot: decodeSnapshot(refresh.snapshot, 'refresh.snapshot') };
  }
  if (!operation.add && !operation.remove && !operation.refresh) throw new ShapeError('operation');
  return operation;
}

// Validates one listed file. Accepts the raw bytes (strict UTF-8) or already decoded text.
export function decodeLinkOperation(name: string, content: string | Uint8Array): LinkDecodeResult {
  const id = linkOperationIdFromFilename(name);
  if (!id) return { ok: false, name, reason: 'filename' };
  let source: string;
  if (typeof content === 'string') {
    if (content.length > maxLinkOperationBytes || encoder.encode(content).length > maxLinkOperationBytes) {
      return { ok: false, name, reason: 'too-large' };
    }
    if (/\p{Cs}/u.test(content)) return { ok: false, name, reason: 'encoding' };
    source = content;
  } else {
    if (content.byteLength > maxLinkOperationBytes) return { ok: false, name, reason: 'too-large' };
    try {
      source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
    } catch {
      return { ok: false, name, reason: 'encoding' };
    }
  }
  if (source.charCodeAt(0) === 0xfeff) return { ok: false, name, reason: 'encoding' };
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return { ok: false, name, reason: 'json' };
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && hasOwn(value, 'version') &&
    (value as { version: unknown }).version !== projectCalendarLinkVersion) {
    return { ok: false, name, reason: 'unsupported-version' };
  }
  try {
    const shaped = object(value, 'operation', ['version', 'project', 'add', 'remove', 'refresh']);
    if (shaped.version !== projectCalendarLinkVersion) throw new ShapeError('version');
    return { ok: true, id, operation: decodeShape(id, value) };
  } catch (failure) {
    if (failure instanceof ShapeError) return { ok: false, name, reason: 'invalid', field: failure.field };
    throw failure;
  }
}

function canonicalSnapshot(snapshot: LinkSnapshot): LinkSnapshot {
  const { title, calendar, start, end, checkedAt, state } = snapshot;
  return { title, calendar, start, end, checkedAt, state };
}

// Canonical text: fixed key order, sorted `remove`, no whitespace, trailing newline.
export function encodeLinkOperation(operation: ProjectCalendarLinkOperation): string {
  const value: Record<string, unknown> = { version: 1, project: operation.project };
  if (operation.add) {
    const { source, uid, occurrence, snapshot } = operation.add;
    value.add = {
      source: { kind: source.kind, key: source.key }, uid,
      occurrence: occurrence && { kind: occurrence.kind, value: occurrence.value }, snapshot: canonicalSnapshot(snapshot),
    };
  }
  if (operation.remove) value.remove = [...operation.remove].sort();
  if (operation.refresh) {
    const { addition, revision, snapshot } = operation.refresh;
    value.refresh = { addition, revision, snapshot: canonicalSnapshot(snapshot) };
  }
  return `${JSON.stringify(value)}\n`;
}

// Read-back comparison after a lost create response or an existing path.
export function sameLinkOperation(left: ProjectCalendarLinkOperation, right: ProjectCalendarLinkOperation): boolean {
  return encodeLinkOperation(left) === encodeLinkOperation(right);
}

function sealed(id: string, operation: ProjectCalendarLinkOperation): EncodedLinkOperation {
  const text = encodeLinkOperation(operation);
  const decoded = decodeLinkOperation(`${id}.json`, text);
  if (!decoded.ok) throw new Error(`Invalid calendar link (${decoded.field ?? decoded.reason}).`);
  return { id, operation: decoded.operation, path: linkOperationPath(id), text };
}

// `replaces` lists the observed additions a replacement unlinks in the same operation.
export function createLinkAddition(project: string, add: LinkAddition, replaces: readonly string[] = [],
  id = newLinkOperationId()): EncodedLinkOperation {
  return sealed(id, { version: 1, project, add, ...(replaces.length ? { remove: [...replaces] } : {}) });
}

// Unlinks every addition the user saw for one projected row.
export function createLinkRemoval(link: Pick<ProjectedCalendarLink, 'project' | 'additions'>,
  id = newLinkOperationId()): EncodedLinkOperation {
  return sealed(id, { version: 1, project: link.project, remove: [...link.additions] });
}

// Only the owning device of a device-scoped addition appends a refresh, with a revision it persisted.
export function createLinkRefresh(project: string, addition: string, revision: number, snapshot: LinkSnapshot,
  id = newLinkOperationId()): EncodedLinkOperation {
  return sealed(id, { version: 1, project, refresh: { addition, revision, snapshot } });
}

export interface LinkListingEntry { name: string; content: string | Uint8Array }
export interface LinkHistoryMerge { operations: LinkOperationRecord[]; issues: LinkIssue[]; unlisted: string[] }

// Unions known history with one listing. Operations are immutable and never deleted in v1, so an entry
// missing from a partial or failed listing stays known (`unlisted` lets the transport report it).
// A different payload under a known UUID never replaces the known copy.
export function mergeLinkHistory(known: readonly LinkOperationRecord[], listing: readonly LinkListingEntry[]): LinkHistoryMerge {
  const issues: LinkIssue[] = [];
  const operations = new Map<string, ProjectCalendarLinkOperation>();
  for (const record of known) {
    let decoded: LinkDecodeResult = { ok: false, name: String(record?.id), reason: 'filename' };
    if (isLinkOperationId(record?.id)) {
      try {
        decoded = decodeLinkOperation(`${record.id}.json`, encodeLinkOperation(record.operation));
      } catch {
        decoded = { ok: false, name: `${record.id}.json`, reason: 'invalid', field: 'operation' };
      }
    }
    if (decoded.ok) operations.set(decoded.id, decoded.operation);
    else issues.push({ kind: 'ignored-file', name: decoded.name, reason: decoded.reason, field: decoded.field });
  }
  const listed = new Map<string, ProjectCalendarLinkOperation>();
  const conflicted = new Set<string>();
  const fresh: LinkOperationRecord[] = [];
  for (const entry of [...listing].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const decoded = decodeLinkOperation(entry.name, entry.content);
    if (!decoded.ok) {
      issues.push({ kind: 'ignored-file', name: decoded.name, reason: decoded.reason, field: decoded.field });
      continue;
    }
    const seen = listed.get(decoded.id);
    if (seen) {
      issues.push({ kind: 'duplicate-listing', id: decoded.id });
      if (!sameLinkOperation(seen, decoded.operation)) conflicted.add(decoded.id);
      continue;
    }
    listed.set(decoded.id, decoded.operation);
    const existing = operations.get(decoded.id);
    if (existing) {
      if (!sameLinkOperation(existing, decoded.operation)) conflicted.add(decoded.id);
    } else fresh.push({ id: decoded.id, operation: decoded.operation });
  }
  const dropped: string[] = [];
  for (const record of fresh) {
    if (conflicted.has(record.id)) continue;
    if (operations.size >= maxLinkOperations) dropped.push(record.id);
    else operations.set(record.id, record.operation);
  }
  for (const id of [...conflicted].sort()) issues.push({ kind: 'conflicting-copy', id });
  if (dropped.length) issues.push({ kind: 'listing-limit', dropped });
  const ids = [...operations.keys()].sort();
  return {
    operations: ids.map((id) => ({ id, operation: operations.get(id)! })),
    issues,
    unlisted: ids.filter((id) => !listed.has(id)),
  };
}

export function linkIdentity(project: string, add: Pick<LinkAddition, 'source' | 'uid' | 'occurrence'>): string {
  return JSON.stringify([project, add.source.kind, add.source.key, add.uid, add.occurrence?.kind ?? null, add.occurrence?.value ?? null]);
}

function compare(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }

// Deterministic for any set and order of valid operations:
// - an addition is active unless any remove in the same project lists it, whether seen before or after it;
// - active additions with one identity project as one row; different calendars, sources or occurrences stay apart;
// - a refresh only replaces the snapshot of an active device-scoped addition, highest revision first;
// - a row shows the snapshot observed most recently (`checkedAt`), then the greatest addition UUID.
export function projectCalendarLinks(records: readonly LinkOperationRecord[]): ProjectCalendarLinkProjection {
  const issues: LinkIssue[] = [];
  const byId = new Map<string, ProjectCalendarLinkOperation>();
  for (const { id, operation } of records) if (!byId.has(id)) byId.set(id, operation);
  const ids = [...byId.keys()].sort();
  const removed = new Set<string>();
  for (const id of ids) {
    const operation = byId.get(id)!;
    for (const addition of operation.remove ?? []) {
      const target = byId.get(addition);
      if (target?.add && target.project !== operation.project) {
        issues.push({ kind: 'remove-project-mismatch', operation: id, addition });
      } else removed.add(addition);
    }
  }
  const refreshes = new Map<string, { operation: string; revision: number; snapshot: LinkSnapshot }[]>();
  for (const id of ids) {
    const { project, refresh } = byId.get(id)!;
    if (!refresh) continue;
    const target = byId.get(refresh.addition);
    const issue = { operation: id, addition: refresh.addition };
    if (!target?.add) { issues.push({ kind: 'refresh-awaiting-addition', ...issue }); continue; }
    if (target.project !== project) { issues.push({ kind: 'refresh-project-mismatch', ...issue }); continue; }
    if (target.add.source.kind === 'caldav') { issues.push({ kind: 'refresh-not-device-scoped', ...issue }); continue; }
    // A refresh never restores an unlinked addition, whatever its revision or arrival order.
    if (removed.has(refresh.addition)) { issues.push({ kind: 'refresh-inactive', ...issue }); continue; }
    const list = refreshes.get(refresh.addition) ?? [];
    list.push({ operation: id, revision: refresh.revision, snapshot: refresh.snapshot });
    refreshes.set(refresh.addition, list);
  }
  const revisions = new Map<string, { revision: number; operation: string; snapshot: LinkSnapshot }>();
  for (const addition of [...refreshes.keys()].sort()) {
    const list = refreshes.get(addition)!;
    const top = Math.max(...list.map(({ revision }) => revision));
    // `ids` is sorted, so an equal revision resolves to the greatest operation UUID.
    const latest = list.filter(({ revision }) => revision === top);
    const chosen = latest[latest.length - 1];
    revisions.set(addition, chosen);
    if (new Set(latest.map(({ snapshot }) => JSON.stringify(canonicalSnapshot(snapshot)))).size > 1) {
      issues.push({ kind: 'refresh-revision-conflict', addition, revision: top, operations: latest.map(({ operation }) => operation) });
    }
  }
  const rows = new Map<string, ProjectedCalendarLink>();
  for (const id of ids) {
    const { project, add } = byId.get(id)!;
    if (!add || removed.has(id)) continue;
    const refreshed = revisions.get(id);
    const candidate = refreshed
      ? { snapshot: refreshed.snapshot, from: { addition: id, revision: refreshed.revision, operation: refreshed.operation } }
      : { snapshot: add.snapshot, from: { addition: id, revision: 0, operation: id } };
    const identity = linkIdentity(project, add);
    const row = rows.get(identity);
    if (!row) {
      rows.set(identity, {
        identity, project, source: { ...add.source }, deviceScoped: add.source.kind !== 'caldav', uid: add.uid,
        occurrence: add.occurrence && { ...add.occurrence }, additions: [id],
        snapshot: candidate.snapshot, snapshotFrom: candidate.from,
      });
      continue;
    }
    row.additions.push(id);
    if (compare(candidate.snapshot.checkedAt, row.snapshot.checkedAt) >= 0) {
      row.snapshot = candidate.snapshot;
      row.snapshotFrom = candidate.from;
    }
  }
  const links = [...rows.values()].sort((a, b) => compare(a.project, b.project) || compare(a.identity, b.identity));
  return { links, issues };
}

export function projectLinksFor(projection: ProjectCalendarLinkProjection, project: string): ProjectedCalendarLink[] {
  return projection.links.filter((link) => link.project === project);
}
