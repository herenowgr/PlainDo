// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { parseDocument, parseRecord } from '../../core/parser/parseDocument.ts';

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

function identity(raw: string): string | undefined {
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

/**
 * Both devices only added lines after the end of the shared base, such as two Inbox captures.
 * Keep the base, then the server's lines, then this device's lines. Duplicate text or IDs still need review.
 */
function mergeAppends(baseText: string, localText: string, remoteText: string): string | undefined {
  if (!localText.startsWith(baseText) || !remoteText.startsWith(baseText)) return;
  const eol = /\r\n/u.test(baseText) ? '\r\n' : '\n';
  const openLine = baseText !== '' && !/\n$/u.test(baseText);
  const addition = (text: string) => {
    const added = text.slice(baseText.length);
    if (!openLine) return added;
    // Text right after an unterminated last line edits that line instead of adding one.
    const separator = /^\r?\n/u.exec(added)?.[0];
    return separator === undefined ? undefined : added.slice(separator.length);
  };
  const remote = addition(remoteText);
  const local = addition(localText);
  if (remote === undefined || local === undefined) return;
  const lines = (text: string) => parseDocument(text).lines.map(({ raw }) => raw.trim()).filter(Boolean);
  const remoteLines = new Set(lines(remote));
  const remoteIds = new Set([...remoteLines].map(identity).filter(Boolean));
  if (lines(local).some((line) => remoteLines.has(line) || (identity(line) && remoteIds.has(identity(line))))) return;
  const ended = (text: string) => text === '' || /\n$/u.test(text) ? text : text + eol;
  return baseText + (openLine ? eol : '') + ended(remote) + local;
}

export function mergeText(baseText: string, localText: string, remoteText: string): string | undefined {
  if (localText === remoteText || baseText === remoteText) return localText;
  if (baseText === localText) return remoteText;
  const appended = mergeAppends(baseText, localText, remoteText);
  if (appended !== undefined) return appended;
  const base = parseDocument(baseText);
  const local = parseDocument(localText);
  const remote = parseDocument(remoteText);
  const raw = (document: typeof base) => document.lines.map((line) => line.raw + line.ending);
  const originalLines = raw(base);
  const a = hunk(originalLines, raw(local));
  const b = hunk(originalLines, raw(remote));
  const bom = local.bom === base.bom ? remote.bom : local.bom;
  const affected = [...base.lines.slice(a.start, a.end), ...base.lines.slice(b.start, b.end)];
  if (affected.some((line) => {
    const id = identity(line.raw);
    return base.lines.filter((other) => id ? identity(other.raw) === id : other.raw === line.raw).length > 1;
  })) return;

  if (separated(a, b)) {
    const originals = new Set(originalLines);
    const localAdded = new Set(a.replacement.filter((line) => !originals.has(line)));
    const addedIds = new Set([...localAdded].map(identity).filter(Boolean));
    if (b.replacement.some((line) => localAdded.has(line) || (!originals.has(line) && addedIds.has(identity(line))))) return;
    const merged = apply(originalLines, [a, b]);
    // A replacement without a final newline cannot precede another line.
    if (merged.slice(0, -1).some((line) => !/[\r\n]$/u.test(line))) return;
    return bom + merged.join('');
  }
  if (a.start !== b.start || a.end !== b.end || a.end - a.start !== 1 ||
    a.replacement.length !== 1 || b.replacement.length !== 1) return;
  const original = base.lines[a.start];
  const id = identity(original.raw);
  if (!id || identity(a.replacement[0]) !== id || identity(b.replacement[0]) !== id) return;
  const localFields = changedFields(original.raw, a.replacement[0]);
  if ([...changedFields(original.raw, b.replacement[0])].some((field) => localFields.has(field))) return;
  const pieces = tokenize(original.raw + original.ending);
  const edit = hunk(pieces, tokenize(a.replacement[0]));
  const server = hunk(pieces, tokenize(b.replacement[0]));
  if (!separated(edit, server)) return;
  const line = apply(pieces, [edit, server]).join('');
  if (identity(line) !== id) return;
  return bom + apply(originalLines, [{ start: a.start, end: a.end, replacement: [line] }]).join('');
}
