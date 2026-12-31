// SPDX-License-Identifier: MIT
import { SlidersHorizontal, X } from 'lucide-react';
import { useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Select } from '../../design/Select.tsx';
import { showBottomSheet } from '../../design/showBottomSheet.ts';
import { listNames } from '../../application/recordEditor.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../../core/models/document.ts';
import { energyLevels, isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import { dueOptions, isViewSort, sortOptions } from '@plaindo/gtdtxt-core/rules/views';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';

export const quickLowEnergy = energyLevels.find(({ label }) => label === 'Low')!.context;

// @design-system FC-3239
export function QuickActionFilters({ filters, onChange, mobile = false }: {
  filters: ViewFilters;
  onChange: (patch: Partial<ViewFilters>) => void;
  mobile?: boolean;
}) {
  const className = mobile ? 'text-button mobile-quick-filter' : 'desktop-quick-filter';
  const low = filters.energy === quickLowEnergy;
  const short = filters.maxEstimate === 15;
  return <>
    <button type="button" className={className} aria-label="Low energy" aria-pressed={low}
      onClick={() => onChange({ energy: low ? undefined : quickLowEnergy })}>Low energy</button>
    <button type="button" className={className} aria-label="15 min or less" aria-pressed={short}
      onClick={() => onChange({ maxEstimate: short ? undefined : 15 })}>15 min or less</button>
  </>;
}

type ActionFilterSummary = {
  filters: ViewFilters;
  totalCount: number;
  onChange: (filters: ViewFilters) => void;
};

// @design-system FC-51003
export function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return <button type="button" className="text-button next-action-filter-chip"
    aria-label={`Remove filter: ${label}`} onClick={onRemove}>
    <span>{label}</span><X aria-hidden size="1em" />
  </button>;
}

export function FilterPanel({ title = 'Filters and sort', doneLabel = 'Show results', icon, active, resultCount, children, actions, summary }: {
  title?: string;
  doneLabel?: string;
  /** The button is an icon with a dot while filters are active. */
  icon?: boolean;
  active?: boolean;
  resultCount: number;
  children: ReactNode;
  actions?: ReactNode;
  summary?: ActionFilterSummary;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const openedBy = useRef<HTMLButtonElement>(null);
  const id = useId();
  const activeFilters = summary ? otherActionFilters(summary.filters) : [];
  const [first] = activeFilters;
  const additional = activeFilters.length - 1;
  const hasQuickFilter = summary?.filters.energy === quickLowEnergy || summary?.filters.maxEstimate === 15;
  const open = (opener: HTMLButtonElement) => {
    openedBy.current = opener;
    showBottomSheet(dialog.current);
  };
  const filterTrigger = <button className="text-button filter-trigger" type="button" ref={trigger}
    aria-haspopup="dialog" data-active={active || undefined} aria-label={icon ? `${title}${active ? ', active' : ''}` : undefined}
    onClick={(event) => open(event.currentTarget)}>
    <SlidersHorizontal aria-hidden size={icon ? 20 : 16} />{!icon && <span>{title}{active && ' · active'}</span>}
  </button>;
  return <>
    {filterTrigger}
    {summary && <div className="next-action-filters mobile-action-quick-filters">
      <div className="next-action-filter-row"><QuickActionFilters mobile filters={summary.filters}
        onChange={(patch) => summary.onChange({ ...summary.filters, ...patch })} /></div>
    </div>}
    {summary && (first || hasQuickFilter) && <div className="next-action-filters">
      {first && <div className="next-action-filter-row">
        <FilterChip label={first.label} onRemove={() => {
          trigger.current?.focus({ preventScroll: true });
          summary.onChange({ ...summary.filters, ...first.clear });
        }} />
        {additional > 0 && <button type="button" className="text-button next-action-filter-more" aria-haspopup="dialog"
          aria-label={`Show ${additional} more active ${additional === 1 ? 'filter' : 'filters'}`}
          onClick={(event) => open(event.currentTarget)}>+{additional}</button>}
      </div>}
      <p className="next-action-filter-count" role="status">
        {resultCount} of {summary.totalCount} {summary.totalCount === 1 ? 'action fits' : 'actions fit'}
      </p>
    </div>}
    <dialog className="filter-panel" ref={dialog} aria-labelledby={id}
      onClose={() => (openedBy.current?.isConnected ? openedBy.current : trigger.current)?.focus({ preventScroll: true })}>
      <div className="filter-panel-layout">
        <h2 id={id}>{title}</h2>
        <div className="filter-panel-fields" data-sheet-scroll>{children}</div>
        <footer className="filter-panel-footer">
          {actions}
          <button type="button" className="primary" data-android-back onClick={() => dialog.current?.close()}>
            {doneLabel} <span aria-live="polite">({resultCount})</span>
          </button>
        </footer>
      </div>
    </dialog>
  </>;
}

export function filterSummary(filters: ViewFilters) {
  return [
    filters.query?.trim(),
    ...filters.sources?.map(file => listNames[file]) ?? [],
    filters.availableOnly && 'Available actions only',
    ...otherActionFilters(filters, true).map(entry => entry.label),
    filters.from, filters.to,
    filters.archiveSource && listNames[filters.archiveSource],
    filters.archiveStatus === 'completed' ? 'Completed' : filters.archiveStatus === 'cancelled' ? 'Cancelled' : '',
    filters.sort && `Sorted by ${sortOptions[filters.sort]}`,
  ].filter(Boolean).join(' · ') || 'All items';
}

function otherActionFilters(filters: ViewFilters, includeQuick = false) {
  const active: { label: string; clear: Partial<ViewFilters> }[] = [];
  const energy = energyLevels.find(({ context }) => context === filters.energy);
  if (energy && (includeQuick || energy.context !== quickLowEnergy)) {
    active.push({ label: `${energy.label} energy`, clear: { energy: undefined } });
  }
  if (filters.maxEstimate !== undefined && (includeQuick || filters.maxEstimate !== 15)) {
    active.push({ label: `${filters.maxEstimate} min or less`, clear: { maxEstimate: undefined } });
  }
  if (filters.context) active.push({ label: `@${filters.context}`, clear: { context: undefined } });
  if (filters.project) active.push({ label: `+${filters.project}`, clear: { project: undefined } });
  if (filters.priority) active.push({ label: `Priority ${filters.priority}`, clear: { priority: undefined } });
  if (filters.due) {
    active.push({ label: `Due: ${dueOptions[filters.due]}`, clear: { due: undefined, from: undefined, to: undefined } });
  }
  return active;
}

export function ActiveContextFilter({ context, remove }: { context: string; remove: () => void }) {
  return <button type="button" className="active-context-filter" aria-label={`Remove context @${context}`} onClick={remove}>
    <span>@{context}</span><X aria-hidden size={16} />
  </button>;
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
