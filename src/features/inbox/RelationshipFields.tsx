// SPDX-License-Identifier: MIT
import type { ReactNode } from 'react';
import type { EditableFile, RelationshipDraft } from '../../application/recordEditor.ts';
import { Select } from '../../design/Select.tsx';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { listNames } from '../../core/models/document.ts';
import { dependencyIds, horizonLevel, indexIdentities, metadataValues, recordKey, validRecordId } from '../../core/rules/relationships.ts';

type Link = NonNullable<RelationshipDraft['parent']>;
type RelationshipField = 'parent' | 'after' | 'area';
type RelationshipProps = {
  records: LocatedRecord[];
  item?: LocatedRecord;
  destination: EditableFile;
  links: RelationshipDraft;
  horizon?: string;
  onChange: (links: RelationshipDraft) => void;
  // DS-FORM-02: the editor passes the field's id/aria attributes and its error message.
  control?: (field: RelationshipField) => { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string };
  error?: (field: RelationshipField) => ReactNode;
};

function horizonLinkField({ records, item, links, onChange, control, error, horizon }: RelationshipProps,
  field: 'parent' | 'area', identities: ReturnType<typeof indexIdentities>, keyOf: (target: Link) => string,
) {
  const childLevel = /^[2-5]$/u.test(horizon ?? '') ? Number(horizon) : undefined;
  const horizonLabel = field === 'area' ? 'Area' : 'Parent horizon';
  const possibleHorizons = records.filter((row) => {
    const level = horizonLevel(row);
    if (level === undefined || row.record.status !== 'open' || (item && recordKey(row) === recordKey(item))) return false;
    if (field === 'area' ? level !== 2 : childLevel === undefined || level <= childLevel) return false;
    const [id] = metadataValues(row, 'id');
    return !identities.issue(row) && (id === undefined || validRecordId(id));
  });
  const originalHorizons = item ? metadataValues(item, field) : [];
  const selectedHorizon = links[field];
  const multipleHorizons = selectedHorizon === undefined && originalHorizons.length > 1;
  let horizonValue = '';
  if (selectedHorizon) horizonValue = keyOf(selectedHorizon);
  else if (multipleHorizons) horizonValue = 'original-links';
  else if (selectedHorizon === undefined && originalHorizons[0]) horizonValue = `id:${originalHorizons[0]}`;
  const existingHorizon = horizonValue && !possibleHorizons.some((row) => keyOf(row) === horizonValue);
  const horizonId = horizonValue.startsWith('id:') ? horizonValue.slice(3) : '';

  function inactiveLabel() {
    if (multipleHorizons) return `Conflicting links: ${originalHorizons.join(', ')}`;
    if (!horizonId) return 'Ineligible target';
    if (!validRecordId(horizonId)) return `Invalid ID: ${horizonId}`;
    if (!identities.has(horizonId)) return `Missing ID: ${horizonId}`;
    if (!identities.resolve(horizonId)) return `Ambiguous ID: ${horizonId}`;
    return `Ineligible target: ${horizonId}`;
  }

  return <div {...control?.(field)} tabIndex={-1}>
    <label><span data-editor-tone={horizonValue ? 'link' : ''}>{horizonLabel}</span>
      <Select label={horizonLabel} value={horizonValue} onChange={(value) => {
        const target = possibleHorizons.find((row) => keyOf(row) === value);
        onChange({ ...links, [field]: target ?? null });
      }}>
        <option value="">—</option>
        {existingHorizon && <option value={horizonValue}>{inactiveLabel()}</option>}
        {possibleHorizons.map((row) => <option key={keyOf(row)} value={keyOf(row)}>
          {`${row.record.description || row.raw} (H${horizonLevel(row)})`}
        </option>)}
      </Select>
    </label>
    {error?.(field)}
  </div>;
}

export function RelationshipFields(props: RelationshipProps) {
  const { records, item, destination, links, onChange, control, error } = props;
  const identities = indexIdentities(records);
  const byKey = new Map(records.map((row) => [recordKey(row), row]));

  function key(target: Link) {
    if ('id' in target) return `id:${target.id}`;
    const row = byKey.get(recordKey(target));
    const id = row ? metadataValues(row, 'id')[0] : undefined;
    return id ? `id:${id}` : recordKey(target);
  }

  if (destination === 'horizons.txt') return horizonLinkField(props, 'parent', identities, key);
  const candidates = records.filter((row) =>
    (!item || recordKey(row) !== recordKey(item)) &&
    (row.file === 'todo.txt' || row.file === 'projects.txt') &&
    row.record.status === 'open' && !identities.issue(row),
  );
  const possibleParents = candidates.filter((row) => row.file === 'todo.txt');
  const originalParent = item ? metadataValues(item, 'parent')[0] : undefined;
  const parent = links.parent === undefined ? (originalParent ? { id: originalParent } : null) : links.parent;
  const after = links.after ?? (item ? dependencyIds(item).map((id) => ({ id })) : []);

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
      {destination === 'projects.txt' && horizonLinkField(props, 'area', identities, key)}
      {destination === 'todo.txt' && (
        <div {...control?.('parent')} tabIndex={-1}>
        <label><span data-editor-tone={parentKey ? 'link' : ''}>Parent action</span>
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
          <legend data-editor-tone={selected.size ? 'link' : ''}>Prerequisites</legend>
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
