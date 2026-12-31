// SPDX-License-Identifier: MIT
import { diffArrays } from 'diff';
import { parseDocument, parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import type { CollectionFile } from '../../core/models/document.ts';
import { removedOccurrences } from './pull.ts';

type Hunk = { start: number; end: number; replacement: string[] };

function hunk(base: string[], side: string[]): Hunk {
  let start = 0;
  while (start < base.length && start < side.length && base[start] === side[start]) start++;
  let end = base.length;
  let sideEnd = side.length;
  while (end > start && sideEnd > start && base[end - 1] === side[sideEnd - 1]) {
    end--;
    sideEnd--;
  }
  return { start, end, replacement: side.slice(start, sideEnd) };
}

function apply(base: string[], edits: Hunk[]): string[] {
  const result = [...base];
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result.splice(edit.start, edit.end - edit.start, ...edit.replacement);
  }
  return result;
}

function separated(a: Hunk, b: Hunk): boolean {
  if (a.start === b.start) return false;
  return a.end <= b.start || b.end <= a.start;
}

export function identity(raw: string): string | undefined {
  const ids = parseRecord(raw)?.metadata.filter(({ key }) => key === 'id') ?? [];
  return ids.length === 1 ? ids[0].value : undefined;
}

function tokenize(line: string): string[] {
  return line.match(/\s+|\S+/gu) ?? [];
}

function fields(line: string) {
  const record = parseRecord(line);
  const result = new Map<string, unknown>();
  if (!record) return result;
  for (const [key, value] of Object.entries(record)) {
    if (key !== 'metadata') result.set(key, value);
  }
  for (const { key, value } of record.metadata) {
    const name = `metadata:${key}`;
    result.set(name, [...(result.get(name) as string[] | undefined ?? []), value]);
  }
  return result;
}

function changedFields(original: string, changed: string): Set<string> {
  const a = fields(original), b = fields(changed);
  return new Set([...new Set([...a.keys(), ...b.keys()])].filter((key) =>
    JSON.stringify(a.get(key)) !== JSON.stringify(b.get(key))));
}

export function replacesSameFields(original: string, local: string, remote: string): boolean {
  if (!parseRecord(original) || !parseRecord(local) || !parseRecord(remote)) return false;
  const localChanges = changedFields(original, local);
  const remoteChanges = changedFields(original, remote);
  const versions = [original, local, remote].map(fields);
  return remoteChanges.size > 0 && [...remoteChanges].every((field) =>
    localChanges.has(field) && field !== 'contexts' && field !== 'projects' && versions.every((version) => {
      const value = version.get(field);
      return !Array.isArray(value) || value.length <= 1;
    }));
}

type Line = { raw: string; ending: string };
/** Replaces base lines [start, end) with lines. An insertion has start === end. */
type LineEdit = { start: number; end: number; lines: Line[] };

/** One device's changes as the smallest independent edits, so that each record merges on its own. */
function lineEdits(base: Line[], side: Line[], key: (raw: string) => string) {
  const edits: LineEdit[] = [];
  const endings = new Map<number, string>();
  let at = 0, sideAt = 0, removed = 0;
  const flush = (added: Line[]) => {
    const start = at - removed;
    if (removed === added.length || !added.length) {
      for (let index = 0; index < removed; index++) {
        edits.push({ start: start + index, end: start + index + 1, lines: added.slice(index, index + 1) });
      }
    } else edits.push({ start, end: at, lines: added });
    removed = 0;
  };
  for (const change of diffArrays(base.map(({ raw }) => key(raw)), side.map(({ raw }) => key(raw)))) {
    const { length } = change.value;
    if (change.removed) { removed = length; at += length; continue; }
    if (change.added) { flush(side.slice(sideAt, sideAt + length)); sideAt += length; continue; }
    flush([]);
    for (let index = 0; index < length; index++, at++, sideAt++) {
      const original = base[at], line = side[sideAt];
      if (line.raw !== original.raw) edits.push({ start: at, end: at + 1, lines: [line] });
      else if (line.ending !== original.ending) endings.set(at, line.ending);
    }
  }
  flush([]);
  return { edits, endings };
}

/** Both devices changed the same record: keep both changes when they touch different fields. */
function mergeRecord(original: Line, local: Line, remote: Line): Line | undefined {
  const id = identity(original.raw);
  if (!id || identity(local.raw) !== id || identity(remote.raw) !== id) return;
  const localFields = changedFields(original.raw, local.raw);
  if ([...changedFields(original.raw, remote.raw)].some((field) => localFields.has(field))) return;
  const pieces = tokenize(original.raw);
  const edit = hunk(pieces, tokenize(local.raw));
  const server = hunk(pieces, tokenize(remote.raw));
  if (!separated(edit, server)) return;
  const raw = apply(pieces, [edit, server]).join('');
  if (identity(raw) !== id) return;
  return { raw, ending: local.ending === original.ending ? remote.ending : local.ending };
}

function reordered(base: Line[], side: Line[]) {
  return base.length === side.length && base.some(({ raw }, i) => raw !== side[i].raw) &&
    !removedOccurrences(base.map(({ raw }) => raw), side.map(({ raw }) => raw)).length;
}

/** Three-way merge by record. Undefined when the changes require review. */
export function mergeText(baseText: string, localText: string, remoteText: string, file?: CollectionFile): string | undefined {
  if (localText === remoteText || baseText === remoteText) return localText;
  if (baseText === localText) return remoteText;
  const documents = [baseText, localText, remoteText].map((text) => parseDocument(text));
  const [base, local, remote] = documents;
  // A sort or its Undo applies only to the exact archive the user reviewed.
  if (file === 'done.txt' && (reordered(base.lines, local.lines) || reordered(base.lines, remote.lines))) return;
  // A record with an id: is the same record wherever its text changed. Other lines are known only by their text.
  const repeated = new Set(documents.flatMap(({ lines }) => {
    const ids = lines.flatMap(({ raw }) => identity(raw) ?? []);
    return ids.filter((id, index) => ids.indexOf(id) !== index);
  }));
  const keys = new Map<string, string>();
  const key = (raw: string) => {
    let value = keys.get(raw);
    if (value === undefined) {
      const id = identity(raw);
      keys.set(raw, value = id && !repeated.has(id) ? `id:${id}` : `raw:${raw}`);
    }
    return value;
  };
  const count = (lines: Line[]) => {
    const counts = new Map<string, number>();
    for (const { raw } of lines) {
      if (!raw.trim()) continue;
      const name = identity(raw) ? `id:${identity(raw)}` : `raw:${raw.trim()}`;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  };
  const originals = count(base.lines);
  const mine = lineEdits(base.lines, local.lines, key);
  const theirs = lineEdits(base.lines, remote.lines, key);
  // Which copy of a repeated record changed is only a guess.
  if ([...mine.edits, ...theirs.edits].some(({ start, end }) =>
    [...count(base.lines.slice(start, end)).keys()].some((name) => originals.get(name)! > 1))) return;

  const edits = [...theirs.edits];
  for (const edit of mine.edits) {
    const overlap = edits.findIndex((other) => edit.start < other.end && other.start < edit.end ||
      edit.start === edit.end && other.start === other.end && edit.start === other.start && sameLines(edit.lines, other.lines));
    if (overlap === -1) {
      // At one position the server's additions come first, as they do on the server.
      edits.push(edit);
      continue;
    }
    const other = edits[overlap];
    if (edit.start !== other.start || edit.end !== other.end) return;
    if (sameLines(edit.lines, other.lines)) {
      // The same new text without an id: could be two separate captures.
      if (edit.start === edit.end && edit.lines.some(({ raw }) => raw.trim() && !identity(raw))) return;
      continue;
    }
    if (edit.end - edit.start !== 1 || edit.lines.length !== 1 || other.lines.length !== 1) return;
    const record = mergeRecord(base.lines[edit.start], edit.lines[0], other.lines[0]);
    if (!record) return;
    edits[overlap] = { ...edit, lines: [record] };
  }

  let result: Line[] = [];
  for (let index = 0; index <= base.lines.length; index++) {
    for (const { start, end, lines } of edits) if (start === index && end === index) result.push(...lines);
    if (index === base.lines.length) break;
    const replaced = edits.find(({ start, end }) => start <= index && index < end);
    if (replaced) { if (replaced.start === index) result.push(...replaced.lines); }
    else result.push({ raw: base.lines[index].raw, ending: mine.endings.get(index) ?? theirs.endings.get(index) ?? base.lines[index].ending });
  }
  // A record moved or added by both devices must not appear twice.
  const versions = [originals, count(local.lines), count(remote.lines)];
  // One device removed a record that only changed its place on the other: it stays removed.
  const removed = new Set([...originals].flatMap(([name, total]) =>
    total === 1 && versions.some((version) => !version.has(name)) ? [name] : []));
  const texts = new Set(base.lines.map(({ raw }) => raw.trim()));
  const nameOf = (raw: string) => identity(raw) ? `id:${identity(raw)}` : `raw:${raw.trim()}`;
  if (result.some(({ raw }) => removed.has(nameOf(raw)) && !texts.has(raw.trim()))) return;
  result = result.filter(({ raw }) => !removed.has(nameOf(raw)));
  for (const [name, total] of count(result)) {
    if (total > Math.max(...versions.map((version) => version.get(name) ?? 0))) return;
  }
  const eol = documents.flatMap(({ lines }) => lines).find(({ ending }) => ending)?.ending ?? '\n';
  const bom = local.bom === base.bom ? remote.bom : local.bom;
  return bom + result.map(({ raw, ending }, index) => raw + (ending || (index < result.length - 1 ? eol : ''))).join('');
}

function sameLines(a: Line[], b: Line[]) {
  return a.length === b.length && a.every(({ raw }, index) => raw.trim() === b[index].raw.trim());
}
