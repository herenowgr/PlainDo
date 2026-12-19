// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import { SlidersVertical } from 'lucide-react';
import { energyLevels } from '../../core/rules/energy.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { dueOptions, sortOptions } from '../../core/rules/views.ts';
import type { ViewFilters } from '../../core/rules/views.ts';
import { FilterFields, SortField } from '../inbox/ViewFilters.tsx';

const low = energyLevels.find(({ label }) => label === 'Low')!.context;

export function DesktopFilters({ filters, records, contexts, matches, quick, onChange, onSave }: {
  filters: ViewFilters;
  records: readonly LocatedRecord[];
  contexts?: readonly string[];
  matches: number;
  quick: boolean;
  onChange: (filters: ViewFilters) => void;
  onSave: () => void;
}) {
  const [draft, setDraft] = useState<ViewFilters>();
  const filterButton = useRef<HTMLButtonElement>(null);
  const active = Object.entries(filters).some(([field, value]) => field !== 'sort' && value !== undefined);
  const sorted = !!filters.sort && filters.sort !== 'default';
  const due = filters.due === 'range' ? [filters.from, filters.to].filter(Boolean).join(' – ') : filters.due && dueOptions[filters.due];
  const detail = [filters.context && `@${filters.context}`, filters.project && `+${filters.project}`,
    filters.priority && `Priority ${filters.priority}`, due,
    filters.maxEstimate !== undefined && (!quick || filters.maxEstimate !== 15) && `${filters.maxEstimate} min or less`,
    filters.energy && (!quick || filters.energy !== low) && `${energyLevels.find(({ context }) => context === filters.energy)?.label} energy`,
    sorted && filters.sort && `Sorted by ${sortOptions[filters.sort]}`,
  ].filter(Boolean).join(' · ');
  const clear = () => { setDraft(undefined); onChange({ sort: filters.sort }); };

  return <section className="desktop-filtering" aria-label="Action filters">
    <div className="desktop-filter-tools">
      {quick && <>
        <button type="button" className="desktop-quick-filter" aria-pressed={filters.energy === low}
          onClick={() => onChange({ ...filters, energy: filters.energy === low ? undefined : low })}>Low energy</button>
        <button type="button" className="desktop-quick-filter" aria-pressed={filters.maxEstimate === 15}
          onClick={() => onChange({ ...filters, maxEstimate: filters.maxEstimate === 15 ? undefined : 15 })}>15 min or less</button>
      </>}
      <button type="button" ref={filterButton} className="desktop-filter-button" aria-expanded={!!draft}
        aria-controls={draft ? 'desktop-filters' : undefined} onClick={() => setDraft(draft ? undefined : filters)}>
        <SlidersVertical aria-hidden size="1.05em" /> Filters and sort
      </button>
    </div>
    {draft && <form className="desktop-filter-tools desktop-filter-form" id="desktop-filters" onSubmit={(event) => {
      event.preventDefault();
      onChange(draft);
      setDraft(undefined);
      filterButton.current?.focus();
    }}>
      <FilterFields records={records} filters={draft} energy contextPicker={contexts !== undefined}
        additionalContexts={contexts} sortPicker={false} onChange={setDraft} />
      <footer className="desktop-filter-footer">
        <SortField value={draft.sort} onChange={(sort) => setDraft({ ...draft, sort })} />
        <button type="submit" className="desktop-filter-button">Apply</button>
      </footer>
    </form>}
    {(!quick || active || sorted) && <div className="desktop-filter-summary">
      <small role="status">{matches} of {records.length} {records.length === 1 ? 'action' : 'actions'}{detail && ` · ${detail}`}</small>
      {active && <button type="button" className="desktop-plain-button" onClick={clear}>Clear filters</button>}
      {!draft && (active || sorted) && <button type="button" className="desktop-plain-button" onClick={onSave}>Save view</button>}
    </div>}
  </section>;
}
