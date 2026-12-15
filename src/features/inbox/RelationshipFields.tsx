// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { ReactNode } from 'react';
import type { EditableFile, RelationshipDraft } from '../../application/recordEditor.ts';
import { Select } from '../../design/Select.tsx';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { listNames } from '../../core/models/document.ts';
import { dependencyIds, indexIdentities, metadataValues, recordKey } from '../../core/rules/relationships.ts';

type Link = NonNullable<RelationshipDraft['parent']>;

export function RelationshipFields({ records, item, destination, links, onChange, control, error }: {
  records: LocatedRecord[];
  item?: LocatedRecord;
  destination: EditableFile;
  links: RelationshipDraft;
  onChange: (links: RelationshipDraft) => void;
  // DS-FORM-02: the editor passes the field's id/aria attributes and its error message.
  control?: (field: 'parent' | 'after') => { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string };
  error?: (field: 'parent' | 'after') => ReactNode;
}) {
  const identities = indexIdentities(records);
  const byKey = new Map(records.map((row) => [recordKey(row), row]));
  const candidates = records.filter((row) =>
    (!item || recordKey(row) !== recordKey(item)) &&
    (row.file === 'todo.txt' || row.file === 'projects.txt') &&
    row.record.status === 'open' && !identities.issue(row),
  );
  const possibleParents = candidates.filter((row) => row.file === 'todo.txt');
  const originalParent = item ? metadataValues(item, 'parent')[0] : undefined;
  const parent = links.parent === undefined ? (originalParent ? { id: originalParent } : null) : links.parent;
  const after = links.after ?? (item ? dependencyIds(item).map((id) => ({ id })) : []);

  function key(target: Link) {
    if ('id' in target) return `id:${target.id}`;
    const row = byKey.get(recordKey(target));
    const id = row ? metadataValues(row, 'id')[0] : undefined;
    return id ? `id:${id}` : recordKey(target);
  }

  function label(target: Link) {
    const row = 'id' in target ? identities.resolve(target.id) : byKey.get(recordKey(target));
    if (!row) {
      const id = 'id' in target ? target.id : '';
      return id && identities.has(id) ? `Ambiguous ID: ${id}` : `Missing ID: ${id || 'empty ID'}`;
    }
    const qualifier = row.file === 'projects.txt' ? 'Project'
      : row.file === 'todo.txt' ? 'Action' : listNames[row.file];
    const status = row.record.status === 'open' ? '' : `, ${row.record.status}`;
    return `${row.record.description || row.raw} (${qualifier}${status})`;
  }

  const parentKey = parent ? key(parent) : '';
  const legacyParent = parent && !possibleParents.some((row) => key(row) === parentKey);
  const choices = new Map<string, Link>();
  for (const target of [...candidates, ...after]) choices.set(key(target), target);
  const selected = new Set(after.map(key));

  return (
    <div className="relationships">
      {destination === 'todo.txt' && (
        <div {...control?.('parent')} tabIndex={-1}>
        <label>Parent action
          <Select label="Parent action" value={parentKey} onChange={(value) => {
            const target = possibleParents.find((row) => key(row) === value);
            onChange({ ...links, parent: target ?? null });
          }}>
            <option value="">None</option>
            {legacyParent && <option value={parentKey}>{label(parent)}</option>}
            {possibleParents.map((row) => <option key={key(row)} value={key(row)}>{label(row)}</option>)}
          </Select>
        </label>
        {error?.('parent')}
        </div>
      )}
      {choices.size > 0 && (
        <fieldset {...control?.('after')} tabIndex={-1}>
          <legend>Prerequisites</legend>
          {[...choices].map(([value, target]) => (
            <label className="confirmation" key={value}>
              <input type="checkbox" checked={selected.has(value)} onChange={(event) =>
                onChange({ ...links, after: event.currentTarget.checked ? [...after, target] : after.filter((link) => key(link) !== value) })
              } />
              {label(target)}
            </label>
          ))}
          {error?.('after')}
        </fieldset>
      )}
    </div>
  );
}
