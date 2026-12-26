// SPDX-License-Identifier: MIT
import { androidMailReference } from '../../platform/androidApp.ts';
import {
  ArrowDown, ArrowUp, BookOpen, Briefcase, CalendarDays, Car, Check, ChevronRight, Clock, Ellipsis, Flag, Heart, Hourglass, House,
  Inbox, Layers, Lightbulb, List, Mail, Phone, Search, ShoppingCart, Star, Target, User, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorDelete } from '../../design/EditorDelete.tsx';
import { BackButton } from '../../design/BackButton.tsx';
import { windowsDesktop } from '../../platform/windows.ts';
import type { FormEvent, ReactNode } from 'react';
import { Select } from '../../design/Select.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { listNames } from '../../application/recordEditor.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { viewColors, viewIcons } from '../../core/rules/views.ts';
import type { CustomView, ViewFilters } from '../../core/rules/views.ts';
import { searchTerms } from '../../core/rules/searchText.ts';
import { recordKey } from '../../core/rules/relationships.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { CalendarSearchResults, calendarSearchState, useCalendarResults } from '../calendar/CalendarSearchResults.tsx';
import { FilterFields, FilterPanel } from './ViewFilters.tsx';

const icons = {
  list: List, layers: Layers, star: Star, bolt: Zap, target: Target, flag: Flag, clock: Clock, hourglass: Hourglass,
  calendar: CalendarDays, inbox: Inbox, briefcase: Briefcase, home: House, user: User, phone: Phone, mail: Mail,
  cart: ShoppingCart, car: Car, book: BookOpen, lightbulb: Lightbulb, heart: Heart,
} satisfies Record<CustomView['icon'], unknown>;

type OpenRow = (row: LocatedRecord) => void;
type ExplainAvailability = (row: LocatedRecord) => { reason?: string; warning?: string } | undefined;
type MatchRecords = (filters: ViewFilters) => LocatedRecord[];
export type SearchSource = 'all' | 'lists' | 'calendar';

export function SearchScreen({ records, filters, matchRecords, source, onSource, onChange, onOpen, onBack, onSaveView, explainAvailability }: {
  records: LocatedRecord[];
  filters: ViewFilters;
  matchRecords: MatchRecords;
  source: SearchSource;
  onSource: (source: SearchSource) => void;
  onChange: (filters: ViewFilters) => void;
  onOpen: OpenRow;
  onBack: () => void;
  onSaveView: () => void;
  explainAvailability: ExplainAvailability;
}) {
  const calendar = useCalendar();
  const account = calendar?.account;
  const selectedSource = account ? source : 'lists';
  const query = filters.query ?? '';
  const [desktopQuery, setDesktopQuery] = useState(query);
  const hasQuery = searchTerms(query).length > 0;
  const hasListFilters = !!(filters.sources?.length || filters.availableOnly || filters.context || filters.energy ||
    filters.project || filters.priority || filters.maxEstimate || filters.due || filters.archiveSource || filters.archiveStatus);
  const searching = hasQuery || (selectedSource !== 'calendar' && hasListFilters);
  const search = useRef<HTMLInputElement>(null);
  const rows = selectedSource !== 'calendar' && searching ? matchRecords(filters) : [];
  const events = useCalendarResults(selectedSource !== 'lists' && hasQuery ? account ?? undefined : undefined, calendar?.sync, query);
  const groups = collectionFiles.map((file) => {
    const group = rows.filter((row) => row.file === file);
    return group.length > 0 && <section className="search-result-group" key={file}>
      <h2>{listNames[file]}</h2>
      <ResultRows rows={group} onOpen={onOpen} explainAvailability={explainAvailability} />
    </section>;
  });
  const searchCalendar = account && calendar && selectedSource !== 'lists' && hasQuery
    ? { account, sync: calendar.sync } : undefined;
  const calendarResults = searchCalendar &&
    <CalendarSearchResults {...searchCalendar} rows={events} query={query} fallbackFocus={() => search.current?.focus()} />;
  const noDesktopMatches = rows.length === 0 && events.length === 0 &&
    (!searchCalendar || calendarSearchState(searchCalendar.account, searchCalendar.sync) === 'ready');
  if (windowsDesktop) return <section className="query-screen desktop-search">
    <BackButton onClick={onBack} />
    <h1>Search</h1>
    <form className="desktop-search-form" role="search" onSubmit={(event) => {
      event.preventDefault();
      onSource('all');
      const term = desktopQuery.trim();
      onChange(term ? { query: term } : {});
      search.current?.focus();
    }}>
      <label>{account ? 'Search lists and calendar' : 'Search lists'}
        <input ref={search} type="search" dir="auto" value={desktopQuery} autoFocus onChange={(event) => {
          const value = event.currentTarget.value;
          setDesktopQuery(value);
          if (!value && query) onChange({});
        }} />
      </label>
      <button type="submit" className="primary">Search</button>
    </form>
    {hasQuery && (noDesktopMatches
      ? <p role="status" className="desktop-search-empty">No matching items.</p>
      : <>{groups}{calendarResults}</>)}
  </section>;
  return (
    <section className="query-screen">
      <BackButton onClick={onBack} />
      <h1>Search</h1>
      <label className="query-search">{account ? 'Search lists and calendar' : 'Search lists'}
        <input ref={search} type="search" dir="auto" value={query} autoFocus onChange={(event) => onChange({ ...filters, query: event.currentTarget.value })} />
      </label>
      {account && <label className="query-search">Source
        <Select label="Source" value={selectedSource} onChange={(value) => onSource(value as SearchSource)}>
          <option value="all">All sources</option><option value="lists">GTD lists</option><option value="calendar">Calendar</option>
        </Select>
      </label>}
      {selectedSource !== 'calendar' && <FilterPanel title={account ? 'List filters and sort' : 'Filters and sort'}
        active={hasListFilters} resultCount={rows.length + events.length}>
        <FilterFields records={records} filters={filters} onChange={onChange} sources energy />
      </FilterPanel>}
      <div className="record-controls search-actions">
        {selectedSource !== 'calendar' && <button type="button" className="text-button" onClick={onSaveView}>Save as view</button>}
        <button type="button" className="text-button" onClick={() => { onChange({}); onSource('all'); }}>Clear search and filters</button>
      </div>
      <p className="view-result-count" role="status">{searching ? resultCount(rows.length + events.length)
        : selectedSource === 'calendar' ? 'Enter a search term.' : 'Enter a search term or apply a filter.'}</p>
      {groups}
      {calendarResults}
    </section>
  );
}

export function MyViews({ views, matchRecords, onOpen, onNew, onReorder, onBack, onSearch, onDelete, iconFor }: {
  views: CustomView[];
  matchRecords: MatchRecords;
  onOpen: (view: CustomView) => void;
  onNew: () => void;
  onReorder: (views: CustomView[]) => void;
  onBack: () => void;
  onSearch: () => void;
  iconFor?: (id: string) => LucideIcon | undefined;
  onDelete: (view: CustomView) => Promise<boolean | undefined>;
}) {
  const [deleting, setDeleting] = useState<CustomView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);

  async function remove() {
    if (!deleting || busy) return;
    setBusy(true);
    setError('');
    try {
      if (await onDelete(deleting)) {
        setDeleting(undefined);
        requestAnimationFrame(() => heading.current?.focus());
      } else setError('The view could not be deleted. Try again.');
    } finally { setBusy(false); }
  }

  function reorder(index: number, offset: number) {
    const next = [...views];
    const [view] = next.splice(index, 1);
    next.splice(index + offset, 0, view);
    onReorder(next);
  }

  return (
    <section className={windowsDesktop ? 'query-screen desktop-my-views' : 'query-screen'}>
      {windowsDesktop ? <>
        <BackButton onClick={onBack} />
        <div className="my-views-header">
          <h1 ref={heading} tabIndex={-1}>My Views</h1>
          <div className="desktop-list-tools">
            <button type="button" className="text-button search-trigger" onClick={onSearch}><Search aria-hidden size={18} /> Search</button>
            <button type="button" className="primary desktop-new-item" onClick={onNew}>New view</button>
          </div>
        </div>
      </> : <>
        <nav className="my-views-header" aria-label="My Views navigation">
          <BackButton onClick={onBack}>Home</BackButton>
          <button type="button" className="text-button search-trigger" onClick={onSearch}><Search aria-hidden size={18} /> Search</button>
        </nav>
        <div className="my-views-header">
          <h1 ref={heading} tabIndex={-1}>My Views</h1>
          {views.length > 0 && <button type="button" className="primary" onClick={onNew}>New view</button>}
        </div>
      </>}
      {views.length ? <ul className="records saved-views">
        {views.map((view, index) => <li key={view.id}>
          <ViewLink view={view} icon={iconFor?.(view.id)} count={matchRecords(view.filters).length} onClick={() => onOpen(view)} />
          {views.length > 1 && <div className="record-controls">
            <button type="button" className="text-button view-icon-button" aria-label={`Move ${view.name} up`} disabled={index === 0}
              onClick={() => reorder(index, -1)}><ArrowUp aria-hidden size={18} /></button>
            <button type="button" className="text-button view-icon-button" aria-label={`Move ${view.name} down`} disabled={index === views.length - 1}
              onClick={() => reorder(index, 1)}><ArrowDown aria-hidden size={18} /></button>
          </div>}
          <details className="row-menu">
            <summary aria-label={`More actions for ${view.name}`}><Ellipsis aria-hidden size={20} /></summary>
            <div className="row-menu-content">
              <button type="button" className="text-button destructive-action" onClick={(event) => {
                const menu = event.currentTarget.closest('details');
                if (menu) menu.open = false;
                menu?.querySelector('summary')?.focus();
                setError('');
                setDeleting(view);
              }}>Delete view</button>
            </div>
          </details>
        </li>)}
      </ul> : windowsDesktop ? <p className="empty">No saved views yet. Save the filters you use often as a view.</p>
        : <div className="empty-actions">
          <p>No saved views yet. Save the filters you use often as a view.</p>
          <button type="button" className="primary" onClick={onNew}>New view</button>
        </div>}
      {deleting && <CompactDialog title="Delete view?" busy={busy} onCancel={() => setDeleting(undefined)}>
        <p>{deleting.name}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="record-controls">
          <button type="button" className="text-button" data-android-back autoFocus disabled={busy}
            onClick={() => setDeleting(undefined)}>Cancel</button>
          <button type="button" className="primary danger-button" disabled={busy} onClick={() => void remove()}>Delete view</button>
        </div>
      </CompactDialog>}
    </section>
  );
}

export function ViewLink({ view, count, onClick, icon }: { view: CustomView; count: number; onClick: () => void; icon?: LucideIcon }) {
  const Icon = icon ?? icons[view.icon];
  return <button type="button" className="list-link saved-view-link" onClick={onClick}>
    <span className={windowsDesktop ? 'list-name' : undefined}><Icon data-view-color={view.color} aria-hidden size={windowsDesktop ? '1.1em' : 20} /> {view.name}</span>
    {windowsDesktop ? <span className="desktop-overview-status">{count} {count === 1 ? 'action' : 'actions'} <ChevronRight aria-hidden size="1em" /></span>
      : <span>{count}</span>}
  </button>;
}

export function SavedViewScreen({ view, matchRecords, onBack, onEdit, onOpen, explainAvailability }: {
  view: CustomView;
  matchRecords: MatchRecords;
  onBack: () => void;
  onEdit: () => void;
  onOpen: OpenRow;
  explainAvailability: ExplainAvailability;
}) {
  const rows = matchRecords(view.filters);
  return (
    <section className="query-screen">
      <BackButton onClick={onBack}>{windowsDesktop ? 'Back' : 'My Views'}</BackButton>
      <h1 tabIndex={-1}>{view.name}</h1>
      <button type="button" className="text-button" onClick={onEdit}>Edit view</button>
      <p className="view-result-count" role="status">{resultCount(rows.length)}</p>
      {rows.length > 0 && <ResultRows rows={rows} onOpen={onOpen} explainAvailability={explainAvailability} showSource readOnlyArchive />}
    </section>
  );
}

export function ViewEditor({ view, initialFilters, records, matchRecords, actionsTarget, onCancel, onSave, onDelete }: {
  view?: CustomView;
  initialFilters?: ViewFilters;
  records: LocatedRecord[];
  matchRecords: MatchRecords;
  actionsTarget: HTMLElement | null;
  onCancel: () => void;
  onSave: (view: CustomView) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(view?.name ?? '');
  const [icon, setIcon] = useState<CustomView['icon']>(view?.icon ?? 'list');
  const [color, setColor] = useState<CustomView['color']>(view?.color ?? 'petrol');
  const [pinned, setPinned] = useState(view?.pinned ?? true);
  const [filters, setFilters] = useState<ViewFilters>(view?.filters ?? initialFilters ?? {});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  // DS-FORM-02: the name error is shown under the field, announced, and the field gets focus.
  const [nameError, setNameError] = useState(false);
  const nameId = useId();

  function save(event: FormEvent) {
    event.preventDefault();
    if (confirmDelete) return;
    if (!name.trim()) {
      setNameError(true);
      document.getElementById(nameId)?.focus();
      return;
    }
    onSave({ id: view?.id ?? crypto.randomUUID(), name: name.trim(), icon, color, pinned, filters });
  }

  return <>
    <form id="view-editor" className="editor view-editor" onSubmit={save} noValidate>
      <h1>{view ? 'Edit view' : 'New view'}</h1>
      <label>Name<input id={nameId} value={name} onChange={(event) => { setNameError(false); setName(event.currentTarget.value); }}
        required autoFocus={!view} aria-invalid={nameError || undefined} aria-describedby={nameError ? `${nameId}-error` : undefined} /></label>
      {nameError && <p className="error field-error" id={`${nameId}-error`} role="alert">Enter a name for the view.</p>}
      <label className="confirmation"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.currentTarget.checked)} />Pin to Home</label>
      <FilterPanel doneLabel="Done" resultCount={matchRecords(filters).length}>
        <label className="query-search view-filter-search">Search text<input type="search" dir="auto" value={filters.query ?? ''}
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
          }} onChange={(event) => setFilters({ ...filters, query: event.currentTarget.value })} /></label>
        <FilterFields records={records} filters={filters} onChange={setFilters} sources energy archive />
      </FilterPanel>
      <details className="view-disclosure">
        <summary>Appearance</summary>
        <div className="appearance-fields">
          <AppearancePicker label="Color" value={color} options={viewColors} onChange={setColor}
            render={(key) => <span className="color-swatch" data-view-color={key}><Check aria-hidden size={20} /></span>} />
          <AppearancePicker label="Icon" value={icon} options={viewIcons} onChange={setIcon}
            render={(key) => { const Icon = icons[key]; return <Icon data-view-color={color} aria-hidden size={24} />; }} />
        </div>
      </details>
    </form>
    {actionsTarget && createPortal(<div className="record-controls editor-actions">
      {confirmDelete ? <>
        <button type="button" className="text-button" data-android-back ref={(button) => button?.focus()} onClick={() => {
          setConfirmDelete(false);
          requestAnimationFrame(() => deleteButton.current?.focus());
        }}>Cancel</button>
        <button type="button" className="primary danger-button" onClick={onDelete}>Confirm delete view</button>
      </> : <>
        {view && <EditorDelete label="Delete view" buttonRef={deleteButton} onClick={() => setConfirmDelete(true)} />}
        <button type="button" className="text-button" data-android-back onClick={onCancel}>Cancel</button>
        <button type="submit" form="view-editor" className="primary">Save</button>
      </>}
    </div>, actionsTarget)}
  </>;
}

// DS-PICK-01: a choice among few visual options is a wrapping row of native radio buttons (48 dp targets),
// each labelled for TalkBack, with the chosen name shown next to the group label.
export function AppearancePicker<K extends string>({ label, value, options, onChange, render }: {
  label: string;
  value: K;
  options: Record<K, string>;
  onChange: (value: K) => void;
  render: (key: K) => ReactNode;
}) {
  const name = useId();
  return <fieldset className="appearance-picker">
    <legend>{label} <span className="appearance-value">{options[value]}</span></legend>
    <div className="appearance-options">
      {(Object.keys(options) as K[]).map((key) => <label key={key} className="appearance-option" title={options[key]}>
        <input type="radio" name={name} value={key} checked={key === value} aria-label={options[key]}
          onChange={() => onChange(key)} />
        {render(key)}
      </label>)}
    </div>
  </fieldset>;
}

function resultCount(count: number) {
  return count === 0 ? 'No matching records.' : count === 1 ? '1 result' : `${count} results`;
}

export function ResultRows({ rows, onOpen, showSource, readOnlyArchive, explainAvailability }: {
  rows: LocatedRecord[]; onOpen: OpenRow; showSource?: boolean; readOnlyArchive?: boolean;
  explainAvailability: ExplainAvailability;
}) {
  return <ul className="records">
    {rows.map((row) => {
      const { reason, warning } = explainAvailability(row) ?? {};
      const mail = androidMailReference(row.record.description);
      const contents = <>
        <span className="query-result-label">
          <span>{mail?.title ?? (row.record.description || row.raw)}</span>
          {mail && <small className="record-metadata">Email · {mail.client}</small>}
          {reason && <small>{reason}</small>}
          {warning && warning !== reason && <small>{warning}</small>}
        </span>
        {showSource && <small>{listNames[row.file]}</small>}
      </>;
      return <li key={recordKey(row)}>
        {readOnlyArchive && row.file === 'done.txt'
          ? <div className="list-link query-result">{contents}</div>
          : <button type="button" className="list-link query-result" data-query-record={recordKey(row)} onClick={() => onOpen(row)}>{contents}</button>}
      </li>;
    })}
  </ul>;
}
