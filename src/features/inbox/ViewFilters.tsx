// SPDX-License-Identifier: MIT
import { SlidersHorizontal } from 'lucide-react';
import { useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Select } from '../../design/Select.tsx';
import { listNames } from '../../application/recordEditor.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { energyLevels, isEnergyContext } from '../../core/rules/energy.ts';
import { dueOptions, isViewSort, sortOptions } from '../../core/rules/views.ts';
import type { ViewFilters } from '../../core/rules/views.ts';

export function FilterPanel({ title = 'Filters and sort', doneLabel = 'Show results', active, resultCount, children, actions }: {
  title?: string;
  doneLabel?: string;
  active?: boolean;
  resultCount: number;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  return <>
    <button className="text-button filter-trigger" type="button" ref={trigger} data-active={active || undefined}
      onClick={() => dialog.current?.showModal()}>
      <SlidersHorizontal aria-hidden size={16} /><span>{title}{active && ' · active'}</span>
    </button>
    <dialog className="filter-panel" ref={dialog} aria-labelledby={id} onClose={() => trigger.current?.focus()}>
      <div className="filter-panel-layout">
        <h2 id={id}>{title}</h2>
        <div className="filter-panel-fields">{children}</div>
        <footer className="filter-panel-footer">
          <p className="view-result-count" role="status">{resultCount} {resultCount === 1 ? 'result' : 'results'}</p>
          {actions && <div className="record-controls">{actions}</div>}
          <button type="button" className="primary" data-android-back onClick={() => dialog.current?.close()}>{doneLabel}</button>
        </footer>
      </div>
    </dialog>
  </>;
}

const estimateChoices = [5, 15, 30, 60] as const;
const byName = (a: string, b: string) => a.localeCompare(b);

/** One-tap filters above Next Actions: time available, energy and context. They share the list's filters with Filters and sort. */
export function QuickFilters({ records, filters, shown, onChange }: {
  records: readonly LocatedRecord[];
  filters: ViewFilters;
  shown: number;
  onChange: (filters: ViewFilters) => void;
}) {
  const contexts = [...new Set(records.flatMap(({ record }) => record.contexts).filter((tag) => !isEnergyContext(tag)))];
  if (filters.context && !contexts.includes(filters.context)) contexts.push(filters.context);
  const energies = energyLevels.filter(({ context }) => filters.energy === context ||
    records.some(({ record }) => record.contexts.includes(context)));
  const update = (patch: Partial<ViewFilters>) => onChange({ ...filters, ...patch });
  const active = filters.maxEstimate !== undefined || !!filters.energy || !!filters.context;
  const chip = (label: string, pressed: boolean, toggle: () => void, name = label) =>
    <button type="button" className="quick-filter" aria-pressed={pressed} aria-label={name} key={name} onClick={toggle}>{label}</button>;
  return <div className="quick-filters">
    <div className="quick-filter-row">
      <div role="group" aria-label="Time available">
        {estimateChoices.map((minutes) => chip(minutes < 60 ? `≤ ${minutes} min` : '≤ 1 h', filters.maxEstimate === minutes,
          () => update({ maxEstimate: filters.maxEstimate === minutes ? undefined : minutes }),
          minutes < 60 ? `Up to ${minutes} minutes` : 'Up to 1 hour'))}
      </div>
      {energies.length > 0 && <div role="group" aria-label="Energy">
        {energies.map(({ context, label }) => chip(`${label} energy`, filters.energy === context,
          () => update({ energy: filters.energy === context ? undefined : context })))}
      </div>}
      {contexts.length > 0 && <div role="group" aria-label="Context">
        {contexts.sort(byName).map((tag) => chip(`@${tag}`, filters.context === tag,
          () => update({ context: filters.context === tag ? undefined : tag })))}
      </div>}
    </div>
    {active && <div className="quick-filter-summary">
      <p className="quick-filter-count" role="status">
        {shown} of {records.length} {records.length === 1 ? 'action' : 'actions'} fit · {[
          filters.maxEstimate !== undefined && (filters.maxEstimate < 60 ? `≤ ${filters.maxEstimate} min` : `≤ ${filters.maxEstimate / 60} h`),
          filters.energy && `${energyLevels.find(({ context }) => context === filters.energy)?.label ?? filters.energy} energy`,
          filters.context && `@${filters.context}`,
        ].filter(Boolean).join(', ')}
      </p>
      <button type="button" className="text-button" onClick={() => update({ maxEstimate: undefined, energy: undefined, context: undefined })}>Clear</button>
    </div>}
  </div>;
}

export function FilterFields({ records, filters, onChange, sources = false, energy = false, archive = false, contextPicker = true,
  additionalContexts = [], sortPicker = true }: {
  records: readonly LocatedRecord[];
  filters: ViewFilters;
  onChange: (filters: ViewFilters) => void;
  sources?: boolean;
  energy?: boolean;
  archive?: boolean;
  contextPicker?: boolean;
  additionalContexts?: readonly string[];
  sortPicker?: boolean;
}) {
  const choices = (field: 'contexts' | 'projects', current?: string) => {
    const values = records.flatMap(({ record }) => record[field]);
    if (field === 'contexts') values.push(...additionalContexts);
    if (current) values.push(current);
    return [...new Set(values)].filter((value) => field !== 'contexts' || !isEnergyContext(value)).sort((a, b) => a.localeCompare(b));
  };
  const update = (patch: Partial<ViewFilters>) => onChange({ ...filters, ...patch });

  return (
    <div className="view-fields">
      {sources && <fieldset className="view-sources">
        <legend>Lists</legend>
        {collectionFiles.map((file) => (
          <label key={file}><input type="checkbox" checked={filters.sources?.includes(file) ?? false}
            onChange={(event) => update({ sources: event.currentTarget.checked ? [...filters.sources ?? [], file] : filters.sources?.filter((item) => item !== file) })} />
            {listNames[file]}</label>
        ))}
        <label><input type="checkbox" checked={filters.availableOnly ?? false}
          onChange={(event) => update({ availableOnly: event.currentTarget.checked || undefined })} />Available actions only</label>
      </fieldset>}
      {contextPicker && <Choice label="Contexts" value={filters.context} empty="Any context" onChange={(context) => update({ context })}>
        {choices('contexts', filters.context).map((tag) => <option key={tag} value={tag}>@{tag}</option>)}
      </Choice>}
      {energy && <Choice label="Energy" value={filters.energy} empty="Any energy"
        onChange={(value) => update({ energy: value && isEnergyContext(value) ? value : undefined })}>
        {energyLevels.map(({ context, label }) => <option key={context} value={context}>{label}</option>)}
      </Choice>}
      <Choice label="Projects" value={filters.project} empty="Any project" onChange={(project) => update({ project })}>
        {choices('projects', filters.project).map((tag) => <option key={tag} value={tag}>+{tag}</option>)}
      </Choice>
      <Choice label="Priority" value={filters.priority} empty="Any priority" onChange={(priority) => update({ priority })}>
        {[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((priority) => <option key={priority}>{priority}</option>)}
      </Choice>
      <label>Maximum estimate (minutes)
        <input type="number" min="1" step="1" value={filters.maxEstimate ?? ''} onChange={(event) => {
          const value = event.currentTarget.valueAsNumber;
          update({ maxEstimate: Number.isSafeInteger(value) && value > 0 ? value : undefined });
        }} />
      </label>
      <Choice label="Due date" value={filters.due} empty="Any date"
        onChange={(value) => update({ due: value as ViewFilters['due'], from: undefined, to: undefined })}>
        {Object.entries(dueOptions).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </Choice>
      {filters.due === 'range' && <>
        <label>From<input type="date" value={filters.from ?? ''} max={filters.to} onChange={(event) => update({ from: event.currentTarget.value || undefined })} /></label>
        <label>To<input type="date" value={filters.to ?? ''} min={filters.from} onChange={(event) => update({ to: event.currentTarget.value || undefined })} /></label>
      </>}
      {archive && <>
        <Choice label="Original list" value={filters.archiveSource} empty="Any list" onChange={(value) => update({ archiveSource: value as ViewFilters['archiveSource'] })}>
          {collectionFiles.slice(0, -1).map((file) => <option value={file} key={file}>{listNames[file]}</option>)}
        </Choice>
        <Choice label="Status" value={filters.archiveStatus} empty="Any status" onChange={(value) => update({ archiveStatus: value as ViewFilters['archiveStatus'] })}>
          <option value="completed">Completed</option><option value="cancelled">Cancelled</option>
        </Choice>
      </>}
      {sortPicker && <SortField value={filters.sort} onChange={(sort) => update({ sort })} />}
    </div>
  );
}

export function SortField({ value, onChange }: { value?: ViewFilters['sort']; onChange: (sort: ViewFilters['sort']) => void }) {
  return (
    <Choice label="Sort by" value={value ?? 'default'} onChange={(sort) => { if (isViewSort(sort)) onChange(sort); }}>
      {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </Choice>
  );
}

function Choice({ label, value, empty, children, onChange }: {
  label: string;
  value?: string;
  empty?: string;
  children: ReactNode;
  onChange: (value: string | undefined) => void;
}) {
  return <label>{label}
    <Select label={label} value={value ?? ''} onChange={(option) => onChange(option || undefined)}>
      {empty && <option value="">{empty}</option>}
      {children}
    </Select>
  </label>;
}
