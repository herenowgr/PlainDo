// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { isCalendarDate } from '../../core/models/collection.ts';
import { collectionFiles } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { parseDocument } from '../../core/parser/parseDocument.ts';
import { importReportPath } from './types.ts';

export type ImportProblem = { file: CollectionFile; line?: number; text?: string; problem: string; warning?: true };

/**
 * Checks an existing collection before its first import (User 0, 2026-12-12). Errors stop the import:
 * text that is not UTF-8, invalid dates and duplicate IDs. IDs that a reference names but no record has
 * are warnings: such a prerequisite counts as satisfied and the record shows a warning.
 */
export function checkCollection(texts: Partial<Record<CollectionFile, string>>, unreadable: readonly CollectionFile[] = []) {
  const problems: ImportProblem[] = unreadable.map((file) => ({ file, problem: 'The file is not valid UTF-8 text. Save it again as UTF-8.' }));
  const rows = collectionFiles.flatMap((file) => texts[file] === undefined ? [] : parseDocument(texts[file]!).lines
    .map(({ raw, record }, index) => ({ file, line: index + 1, raw, record }))
    .filter((row) => row.record));
  const at = (row: typeof rows[number], problem: string, warning?: true) =>
    problems.push({ file: row.file, line: row.line, text: row.raw, problem, ...(warning ? { warning } : {}) });
  const owners = new Map<string, number>();
  for (const row of rows) {
    const { record } = row;
    for (const date of [record!.creationDate, record!.closureDate]) {
      if (date && !isCalendarDate(date)) at(row, `${date} is not a real date. Use YYYY-MM-DD.`);
    }
    for (const { key, value } of record!.metadata) {
      if ((key === 'due' || key === 't') && !isCalendarDate(value)) at(row, `${key}:${value} is not a real date. Use ${key}:YYYY-MM-DD.`);
    }
    const ids = record!.metadata.filter(({ key }) => key === 'id').map(({ value }) => value);
    if (ids.length > 1) at(row, 'The record has more than one id:. Keep one.');
    for (const id of new Set(ids)) owners.set(id, (owners.get(id) ?? 0) + 1);
  }
  for (const row of rows) {
    for (const { key, value } of row.record!.metadata) {
      if (key === 'id' && (owners.get(value) ?? 0) > 1) at(row, `The ID ${value} is used by more than one record. Give each record its own ID.`);
      const references = key === 'after' ? value.split(',') : key === 'parent' ? [value] : [];
      for (const id of references) {
        if (id && !owners.has(id)) {
          at(row, `${key}:${id} names an ID that no record has. PlainDo will treat it as no longer existing.`, true);
        }
      }
    }
  }
  return problems;
}

export function importReport(problems: readonly ImportProblem[], when = new Date()) {
  const errors = problems.filter(({ warning }) => !warning);
  const lines = [
    `PlainDo did not import this collection (${when.toISOString().slice(0, 16).replace('T', ' ')} UTC).`,
    `Fix the ${errors.length === 1 ? 'problem' : `${errors.length} problems`} marked ERROR below, then choose this folder again in PlainDo.`,
    'PlainDo has not changed any list. You can delete this file afterwards.',
    '',
  ];
  for (const file of collectionFiles) {
    const entries = problems.filter((problem) => problem.file === file);
    if (!entries.length) continue;
    lines.push(file);
    for (const { line, text, problem, warning } of entries) {
      lines.push(`  ${warning ? 'WARNING' : 'ERROR'}${line ? ` line ${line}` : ''}: ${problem}`);
      if (text !== undefined) lines.push(`    ${text}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export { importReportPath };
