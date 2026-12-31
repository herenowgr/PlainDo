// SPDX-License-Identifier: MIT
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { importReportPath } from './types.ts';
import { identityLocations, identityProblems } from '../../application/identityDiagnostics.ts';
import { prerequisiteSetupProblem } from '../../application/recordDiagnostics.ts';

export type ImportProblem = { file: CollectionFile; line?: number; text?: string; problem: string; warning?: true };

/**
 * Reports problems in confirmed collection text. The storage flow decides which problems block import.
 */
export function checkCollection(texts: Partial<Record<CollectionFile, string>>, unreadable: readonly CollectionFile[] = [],
  { confirmMissingReferences = unreadable.length === 0 } = {},
) {
  const problems: ImportProblem[] = unreadable.map((file) => ({ file, problem: 'The file is not valid UTF-8 text. Save it again as UTF-8.' }));
  const rows = collectionFiles.flatMap((file) => texts[file] === undefined ? [] : parseDocument(texts[file]!).lines
    .flatMap(({ raw, record }, line) => record ? [{ file, line, raw, record }] : []));
  const at = (row: typeof rows[number], problem: string, warning?: true) =>
    problems.push({ file: row.file, line: row.line + 1, text: row.raw, problem, ...(warning ? { warning } : {}) });
  const owners = identityLocations(rows);
  for (const row of rows) {
    const { record } = row;
    // Core v0.1.1 separates invalid date prefixes from the interpreted dates.
    const invalidPrefixes = 'invalidLeadingDates' in record ? record.invalidLeadingDates : undefined;
    const invalidDates = invalidPrefixes && typeof invalidPrefixes === 'object' ? Object.values(invalidPrefixes) : [];
    const dates = [record.creationDate, record.closureDate, ...invalidDates];
    for (const date of dates) {
      if (typeof date === 'string' && !isCalendarDate(date)) at(row, `${date} is not a real date. Use YYYY-MM-DD.`);
    }
    for (const { key, value } of record.metadata) {
      if ((key === 'due' || key === 't') && !isCalendarDate(value)) at(row, `${key}:${value} is not a real date. Use ${key}:YYYY-MM-DD.`);
    }
    for (const problem of identityProblems(row, owners)) at(row, problem);
  }
  for (const row of rows) {
    for (const { key, value } of row.record.metadata) {
      if (key !== 'after') continue;
      for (const id of value.split(',')) {
        const found = prerequisiteSetupProblem(id, value, owners.has(id), confirmMissingReferences);
        if (found) at(row, found.problem, found.warning);
      }
    }
  }
  if (confirmMissingReferences) {
    for (const row of rows) {
      for (const { key, value } of row.record.metadata) {
        const references = key === 'parent' ? [value] : [];
        for (const id of references) {
          if (id && !owners.has(id)) {
            at(row, `${key}:${id} names an ID that no record has. PlainDo will treat it as no longer existing.`, true);
          }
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
