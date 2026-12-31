// SPDX-License-Identifier: MIT
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { GtdRecord } from '../core/models/document.ts';
import { weeklyReview } from '../core/models/weeklyReview.ts';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { metadataToken } from '@plaindo/gtdtxt-core/parser/tokens';
import { dependencyIds, horizonLevel, indexIdentities, metadataValues, recordKey, validRecordId } from '../core/rules/relationships.ts';
import { rewriteTokens } from '@plaindo/gtdtxt-core/serializer/recordText';
import type { ImportProblem } from '../sync/webdav/importCheck.ts';
import { describeIdentityLocations, identityLocations, identityProblems } from './identityDiagnostics.ts';

export function invalidLeadingDateLabels(record: GtdRecord): string[] {
  const { creationDate, closureDate } = record.invalidLeadingDates ?? {};
  const labels = [];
  if (closureDate) labels.push(`Invalid closure date: ${closureDate}`);
  if (creationDate) labels.push(`Invalid creation date: ${creationDate}`);
  return labels;
}

/**
 * Setup message for one `after:` list item. Malformed prerequisites block the action, while setup can still open the
 * collection. Report a valid ID as absent only after a full read.
 */
export function prerequisiteSetupProblem(id: string, value: string, owned: boolean, confirmed: boolean):
  { problem: string; warning?: true } | undefined {
  if (!validRecordId(id)) {
    return {
      problem: id
        ? `\`${id}\` is not a valid prerequisite ID. Correct or remove \`after:${value}\` to clear this blocker.`
        : `\`after:${value}\` contains an empty prerequisite ID. Correct or remove it to clear this blocker.`,
      warning: true,
    };
  }
  if (confirmed && !owned) {
    return { problem: `Prerequisite \`${id}\` was not found in the collection. This prerequisite does not block the action.`, warning: true };
  }
}

export function mergePrerequisiteFields(raw: string): string | undefined {
  if (/[\r\n]/u.test(raw)) return;
  const record = parseRecord(raw);
  if (record?.status !== 'open') return;
  const fields = record.metadata.filter(({ key }) => key === 'after');
  if (fields.length < 2) return;
  const ids = fields.flatMap(({ value }) => value.split(','));
  if (!ids.every(validRecordId)) return;

  let first = true;
  return rewriteTokens(raw, (token) => {
    if (metadataToken(token)?.key !== 'after') return token;
    if (!first) return null;
    first = false;
    return `after:${ids.join(',')}`;
  });
}

/** An informational comparison of the record's own unambiguous dates. */
export function dueBeforeStart(record: GtdRecord | null, draft: { due?: string; t?: string } = {}) {
  if (record && record.status !== 'open') return false;
  const dates = (key: 'due' | 't') => draft[key] === undefined
    ? record?.metadata.filter((field) => field.key === key).map((field) => field.value) ?? []
    : [draft[key]];
  const [due, ...extraDue] = dates('due');
  const [start, ...extraStart] = dates('t');
  return !!due && !!start && !extraDue.length && !extraStart.length &&
    isCalendarDate(due) && isCalendarDate(start) && due < start;
}

/** Review messages for the editor. They do not determine availability or change import validation. */
export function recordDiagnostics(records: readonly LocatedRecord[], importProblems: readonly ImportProblem[]) {
  const issues = new Map<string, string[]>();
  function add(key: string, message: string) {
    const current = issues.get(key);
    if (!current) issues.set(key, [message]);
    else if (!current.includes(message)) current.push(message);
  }
  for (const { file, line, problem } of importProblems) {
    if (line !== undefined) add(recordKey({ file, line: line - 1 }), problem);
  }

  const identities = indexIdentities(records);
  const locations = identityLocations(records);
  for (const row of records) {
    const key = recordKey(row);
    for (const date of ['t', 'due']) {
      const values = metadataValues(row, date);
      if (values.length > 1) add(key, `More than one ${date}: field. Keep one date.`);
      if (date === 't' && row.file === 'ticklers.txt' && !values.length) add(key, 'This tickler needs a t: start date.');
    }
    for (const problem of identityProblems(row, locations)) add(key, problem);
    for (const id of metadataValues(row, 'id')) {
      // Scheduled reviews keep the six-character ID of older versions until the next occurrence.
      if (!validRecordId(id) && weeklyReview(row)?.id !== id) add(key, `Invalid record ID: ${id}.`);
    }
    const relationship = row.file === 'projects.txt' ? 'area'
      : row.file === 'horizons.txt' || row.file === 'todo.txt' ? 'parent' : undefined;
    if (relationship) {
      const [id, ...rest] = metadataValues(row, relationship);
      if (rest.length) add(key, `More than one ${relationship}: field. Keep one link.`);
      else if (id && !validRecordId(id)) add(key, `Invalid ${relationship} ID: ${id}.`);
      else if (id && identities.has(id) && !identities.resolve(id)) {
        add(key, `Ambiguous ${relationship} ID: ${id}. Possible targets: ${describeIdentityLocations(locations.get(id) ?? [])}.`);
      }
    }
    if (row.file === 'horizons.txt' && horizonLevel(row) === undefined) {
      add(key, 'Use one h: level from 2 to 5.');
    }
    const prerequisites = dependencyIds(row);
    if (prerequisites.some((id) => !validRecordId(id))) {
      add(key, 'An after: field contains an empty or invalid prerequisite ID.');
    }
    for (const id of new Set(prerequisites)) {
      if (validRecordId(id) && identities.has(id) && !identities.resolve(id)) {
        add(key, `Ambiguous after: ID ${id}. Possible targets: ${describeIdentityLocations(locations.get(id) ?? [])}.`);
      }
    }
    if (metadataValues(row, 'after').length > 1) add(key, 'This record has several after: fields. Each listed prerequisite applies.');
    if (row.raw.startsWith('x\t')) add(key, 'A tab follows the leading x. GTD.txt reads this record as open.');
    if (row.record.statusWarning) add(key, row.record.statusWarning);
  }
  return issues;
}
