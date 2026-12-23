// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SlidersVertical } from 'lucide-react';
import { listNames } from '../../application/recordEditor.ts';
import { energyLevels } from '../../core/rules/energy.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { dueOptions, sortOptions } from '../../core/rules/views.ts';
import type { ViewFilters } from '../../core/rules/views.ts';
import { ActiveContextFilter, FilterFields, SortField } from '../inbox/ViewFilters.tsx';

const low = energyLevels.find(({ label }) => label === 'Low')!.context;

export function DesktopFilters({ filters, records, contexts, matches, quick = false, list = false, energy = !list, archive = false, label, slot, children, onChange, onSave }: {
  filters: ViewFilters;
  records: readonly LocatedRecord[];
  contexts?: readonly string[];
  matches: number;
  /** Low energy and 15 min or less, above the list. */
  quick?: boolean;
  /** Any list other than Next Actions and the contexts. Its count shows only while filters or a sort apply. */
  list?: boolean;
  energy?: boolean;
  archive?: boolean;
  label: string;
  /** Where the title row keeps the Filters button. */
  slot: HTMLElement | null;
  /** Buttons that belong to the same row, such as All projects. */
  children?: ReactNode;
  onChange: (filters: ViewFilters) => void;
  onSave?: () => void;
}) {
  const [draft, setDraft] = useState<ViewFilters>();
  const filterButton = useRef<HTMLButtonElement>(null);
  // The dates of a range belong to the due date.
  const count = Object.entries(filters).filter(([field, value]) => !['sort', 'from', 'to'].includes(field) && value !== undefined).length;
  const active = count > 0;
  const sorted = !!filters.sort && filters.sort !== 'default';
  const due = filters.due === 'range' ? [filters.from, filters.to].filter(Boolean).join(' – ') : filters.due && dueOptions[filters.due];
  const detail = [!quick && filters.context && `@${filters.context}`, filters.project && `+${filters.project}`,
    filters.priority && `Priority ${filters.priority}`, due,
    filters.archiveSource && listNames[filters.archiveSource],
    filters.archiveStatus && (filters.archiveStatus === 'completed' ? 'Completed' : 'Cancelled'),
    filters.maxEstimate !== undefined && (!quick || filters.maxEstimate !== 15) && `${filters.maxEstimate} min or less`,
    filters.energy && (!quick || filters.energy !== low) && `${energyLevels.find(({ context }) => context === filters.energy)?.label} energy`,
    sorted && filters.sort && `Sorted by ${sortOptions[filters.sort]}`,
  ].filter(Boolean).join(' · ');
  const clear = () => { setDraft(undefined); onChange({ sort: filters.sort }); };
  const changeQuick = (patch: Partial<ViewFilters>) => {
    onChange({ ...filters, ...patch });
    setDraft((current) => current && { ...current, ...patch });
  };

  return <section className="desktop-filtering" aria-label={label}>
    {slot && createPortal(<button type="button" ref={filterButton} className="text-button desktop-filters-trigger" aria-expanded={!!draft}
      data-active={active || undefined} aria-label={active ? `Filters, ${count} active` : undefined}
      aria-controls={draft ? 'desktop-filters' : undefined} onClick={() => setDraft(draft ? undefined : filters)}>
      <SlidersVertical aria-hidden size="1.05em" /> Filters{active && ` · ${count}`}
    </button>, slot)}
    <div className="desktop-filter-tools">
      {children}
      {quick && <>
        <button type="button" className="desktop-quick-filter" aria-pressed={filters.energy === low}
          onClick={() => changeQuick({ energy: filters.energy === low ? undefined : low })}>Low energy</button>
        <button type="button" className="desktop-quick-filter" aria-pressed={filters.maxEstimate === 15}
          onClick={() => changeQuick({ maxEstimate: filters.maxEstimate === 15 ? undefined : 15 })}>15 min or less</button>
      </>}
    </div>
    {quick && filters.context && <ActiveContextFilter context={filters.context} remove={() => {
      filterButton.current?.focus();
      changeQuick({ context: undefined });
    }} />}
    {draft && <form className="desktop-filter-tools desktop-filter-form" id="desktop-filters" onSubmit={(event) => {
      event.preventDefault();
      onChange(draft);
      setDraft(undefined);
      filterButton.current?.focus();
    }}>
      <FilterFields records={records} filters={draft} energy={energy} archive={archive} contextPicker={list || contexts !== undefined}
        additionalContexts={contexts} sortPicker={false} onChange={setDraft} />
      <footer className="desktop-filter-footer">
        <SortField value={draft.sort} onChange={(sort) => setDraft({ ...draft, sort })} />
        <button type="submit" className="desktop-filter-button">Apply</button>
      </footer>
    </form>}
    {((!quick && !list) || active || sorted) && <div className="desktop-filter-summary">
      <small role="status">{matches} of {records.length} {list ? (records.length === 1 ? 'item' : 'items')
        : (records.length === 1 ? 'action' : 'actions')}{detail && ` · ${detail}`}</small>
      {active && <button type="button" className="desktop-plain-button" onClick={clear}>Clear filters</button>}
      {onSave && !draft && (active || sorted) && <button type="button" className="desktop-plain-button" onClick={onSave}>Save view</button>}
    </div>}
  </section>;
}
