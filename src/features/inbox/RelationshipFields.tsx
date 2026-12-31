// SPDX-License-Identifier: MIT
import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { androidMailTitle } from '../../platform/androidApp.ts';
import type { ReactNode } from 'react';
import type { EditableFile, RelationshipDraft } from '../../application/recordEditor.ts';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { Select } from '../../design/Select.tsx';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { listNames } from '../../core/models/document.ts';
import { dependencyIds, horizonLevel, indexIdentities, metadataValues, recordKey, validRecordId } from '../../core/rules/relationships.ts';
import { foldSearchText } from '@plaindo/gtdtxt-core/rules/searchText';
import './relationship-picker.css';

type Link = NonNullable<RelationshipDraft['parent']>;
type RelationshipField = 'parent' | 'after' | 'area';
type RelationshipProps = {
  records: LocatedRecord[];
  item?: LocatedRecord;
  destination: EditableFile;
  links: RelationshipDraft;
  horizon?: string;
  subtasks?: ReactNode;
  onChange: (links: RelationshipDraft) => void;
  // DS-FORM-02: the editor passes the field's id/aria attributes and its error message.
  control?: (field: RelationshipField) => { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string };
  error?: (field: RelationshipField) => ReactNode;
};

type PrerequisiteOption = { value: string; label: string; detail?: string; target: Link };
type PrerequisiteGroup = { label: string; options: PrerequisiteOption[] };

function PrerequisitePicker({ groups, selected, onCancel, onDone }: {
  groups: PrerequisiteGroup[];
  selected: ReadonlyMap<string, Link>;
  onCancel: () => void;
  onDone: (after: Link[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [draft, setDraft] = useState(() => new Map(selected));
  const resultsId = useId();
  const search = foldSearchText(query.trim());
  const matches = groups.map(({ label, options }) => ({
    label,
    options: options.filter((option) => foldSearchText([option.label, option.detail].join(' ')).includes(search)),
  })).filter(({ options }) => options.length > 0);

  function choices(options: PrerequisiteOption[]) {
    return options.map(({ value, label, detail, target }) => (
      <label className="confirmation" key={value}>
        <input type="checkbox" checked={draft.has(value)} onChange={(event) => {
          const next = new Map(draft);
          if (event.currentTarget.checked) next.set(value, target);
          else next.delete(value);
          setDraft(next);
        }} />
        <span>{label}{detail && <small className="quiet-text">{detail}</small>}</span>
      </label>
    ));
  }

  function done() {
    if (draft.size !== selected.size || [...draft.keys()].some((key) => !selected.has(key))) {
      onDone([...draft.values()]);
    }
    onCancel();
  }

  return <CompactDialog title="Choose prerequisites" onCancel={onCancel}>
    <div className="editor prerequisite-picker">
      <label>Search<input type="search" placeholder="Search all records" value={query} onChange={(event) => {
        setQuery(event.currentTarget.value);
        setExpanded(undefined);
      }} onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
      }} /></label>
      {!search && <div className="prerequisite-categories" aria-label="Record categories" role="group">
        {groups.map(({ label, options }, index) => {
          const open = expanded === label;
          const id = `${resultsId}-${index}`;
          return <div key={label}>
            <button type="button" className="list-link calendar-setting-row" aria-expanded={open} aria-controls={id}
              onClick={() => { setQuery(''); setExpanded(open ? undefined : label); }}>
              <span>{label}</span>
              <span className="calendar-setting-value">{options.length}<ChevronRight aria-hidden size={16} /></span>
            </button>
            <div id={id} className="prerequisite-results" role="group" aria-label={label} hidden={!open}>
              {open && (options.length ? choices(options) : <p className="quiet-text">No records</p>)}
            </div>
          </div>;
        })}
      </div>}
      {search && <div className="prerequisite-results" role="group" aria-label="Matching records">
        {matches.length ? matches.map(({ label, options }) => <section key={label}>
          <p className="quiet-text">{label}</p>
          {choices(options)}
        </section>) : <p className="quiet-text" role="status">No matching records</p>}
      </div>}
      <footer>
        <p className="quiet-text" role="status">{draft.size} selected</p>
        <div className="record-controls">
          <button type="button" className="text-button" data-android-back onClick={onCancel}>Cancel</button>
          <button type="button" className="primary" onClick={done}>Done</button>
        </div>
      </footer>
    </div>
  </CompactDialog>;
}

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
          {`${androidMailTitle(row.record.description) || row.raw} (H${horizonLevel(row)})`}
        </option>)}
      </Select>
    </label>
    {error?.(field)}
  </div>;
}

export function RelationshipFields(props: RelationshipProps) {
  const { records, item, destination, links, onChange, control, error } = props;
  const [pickingPrerequisites, setPickingPrerequisites] = useState(false);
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
    (row.file === 'todo.txt' || row.file === 'projects.txt' || row.file === 'waitingfor.txt') &&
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
    return `${androidMailTitle(row.record.description) || row.raw} (${qualifier}${status})`;
  }

  const parentKey = parent ? key(parent) : '';
  const legacyParent = parent && !possibleParents.some((row) => key(row) === parentKey);
  const selected = new Map(after.map((target) => [key(target), target]));
  const groups: PrerequisiteGroup[] = [
    { file: 'todo.txt', label: 'Actions' },
    { file: 'projects.txt', label: 'Projects' },
    { file: 'waitingfor.txt', label: 'Waiting For' },
  ].map(({ file, label: groupLabel }) => ({
    label: groupLabel,
    options: candidates.filter((row) => row.file === file)
      .map((target) => {
        const parentId = metadataValues(target, 'parent')[0];
        const parentRow = parentId ? identities.resolve(parentId) : undefined;
        const detail = parentRow ? androidMailTitle(parentRow.record.description)
          : target.record.projects.join(' ');
        return { value: key(target), label: androidMailTitle(target.record.description) || target.raw, detail, target };
      }),
  }));
  const optionKeys = new Set(groups.flatMap(({ options }) => options.map(({ value }) => value)));
  const existing = after.filter((target) => !optionKeys.has(key(target)));
  if (existing.length) groups.push({
    label: 'Existing links',
    options: existing.map((target) => ({ value: key(target), label: label(target), target })),
  });

  return (
    <div className="relationships">
      {destination === 'projects.txt' && horizonLinkField(props, 'area', identities, key)}
      {destination === 'todo.txt' && (
        <div {...control?.('parent')} tabIndex={-1}>
        <label><span data-editor-tone={parentKey ? 'link' : ''}>Parent action</span>
          <Select label="Parent action" value={parentKey} searchable onChange={(value) => {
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
      {props.subtasks}
      {(candidates.length > 0 || after.length > 0) && (
        <div className="prerequisites-field" {...control?.('after')} tabIndex={-1}>
          <button type="button" className="text-button"
            onClick={() => setPickingPrerequisites(true)}>Choose prerequisites</button>
          {after.length > 0 && <p className="quiet-text">{after.map(label).join(', ')}</p>}
          {error?.('after')}
          {pickingPrerequisites && <PrerequisitePicker groups={groups} selected={selected}
            onCancel={() => setPickingPrerequisites(false)} onDone={(next) => onChange({ ...links, after: next })} />}
        </div>
      )}
    </div>
  );
}
