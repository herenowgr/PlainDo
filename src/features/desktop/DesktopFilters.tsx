// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useRef, useState } from 'react';
import { SlidersVertical } from 'lucide-react';
import { energyLevels, isEnergyContext } from '../../core/rules/energy.ts';
import type { ViewFilters } from '../../core/rules/views.ts';

const low = energyLevels.find(({ label }) => label === 'Low')!.context;

export function DesktopFilters({ filters, contexts, matches, quick, onChange, onSave }: {
  filters: ViewFilters;
  contexts?: readonly string[];
  matches: number;
  quick: boolean;
  onChange: (filters: ViewFilters) => void;
  onSave: () => void;
}) {
  const [draft, setDraft] = useState<ViewFilters>();
  const filterButton = useRef<HTMLButtonElement>(null);
  const active = filters.context !== undefined || filters.energy !== undefined || filters.maxEstimate !== undefined;
  const detail = [filters.context && `@${filters.context}`,
    filters.maxEstimate !== undefined && (!quick || filters.maxEstimate !== 15) && `${filters.maxEstimate} min or less`,
    filters.energy && (!quick || filters.energy !== low) && `${energyLevels.find(({ context }) => context === filters.energy)?.label} energy`,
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
        <SlidersVertical aria-hidden size="1.05em" /> Filter
      </button>
      {active && <button type="button" className="desktop-plain-button" onClick={onSave}>Save view</button>}
    </div>
    {draft && <form className="desktop-filter-tools desktop-filter-form" id="desktop-filters" onSubmit={(event) => {
      event.preventDefault();
      onChange(draft);
      setDraft(undefined);
      filterButton.current?.focus();
    }}>
      {contexts && <label>Context<select value={draft.context ?? ''} onChange={(event) => setDraft({ ...draft, context: event.currentTarget.value || undefined })}>
        <option value="">Any</option>{contexts.map((tag) => <option key={tag} value={tag}>@{tag}</option>)}
      </select></label>}
      <label>Time<select value={draft.maxEstimate ?? ''} onChange={(event) => setDraft({ ...draft, maxEstimate: Number(event.currentTarget.value) || undefined })}>
        <option value="">Any</option>
        {[5, 15, 30, 60].map((time) => <option key={time} value={time}>{time === 60 ? '1 hour' : `${time} min`}</option>)}
      </select></label>
      <label>Energy<select value={draft.energy ?? ''} onChange={(event) => {
        const selected = event.currentTarget.value;
        setDraft({ ...draft, energy: isEnergyContext(selected) ? selected : undefined });
      }}>
        <option value="">Any</option>{energyLevels.map(({ label, context }) => <option key={context} value={context}>{label}</option>)}
      </select></label>
      <button type="submit" className="desktop-filter-button">Apply</button>
    </form>}
    {active && <div className="desktop-filter-summary">
      {detail && <small>{detail}</small>}
      {matches === 0 && <p role="status">No actions match these filters.</p>}
      <button type="button" className="desktop-plain-button" onClick={clear}>Clear filters</button>
    </div>}
  </section>;
}
