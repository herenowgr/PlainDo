// SPDX-License-Identifier: MIT
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { indexIdentities, locateSelection, metadataValues, newRecordId } from '../core/rules/relationships.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { saveRecord } from './recordEditor.ts';

type Account = NonNullable<JournalDocument['webdav']>['account'];

export function prepareProjectLinkId(current: JournalDocument, account: Account, row: LocatedRecord) {
  const active = current.webdav?.account;
  if (active?.endpoint !== account.endpoint || active.username !== account.username) {
    throw new Error('The active collection changed. Open the project again.');
  }
  const records = readRecords(current.snapshot.collection);
  const project = locateSelection(records, row);
  if (!project || project.file !== 'projects.txt' || project.record.status !== 'open') {
    throw new Error('The project changed. Open it again before linking events.');
  }
  const identities = indexIdentities(records);
  if (identities.issue(project)) throw new Error('Resolve the project ID before linking events.');
  const [existingId] = metadataValues(project, 'id');
  if (existingId) return { snapshot: current.snapshot, projectId: existingId };
  const projectId = newRecordId(identities.isReserved, 'projects.txt');
  const raw = `${project.raw.trimEnd()} id:${projectId}`;
  const collection = saveRecord(current.snapshot.collection, { destination: 'projects.txt', source: project, raw });
  const projectRaw = indexIdentities(readRecords(collection)).resolve(projectId)?.raw ?? raw;
  return { snapshot: { ...current.snapshot, collection, undo: null }, projectId, projectRaw };
}
