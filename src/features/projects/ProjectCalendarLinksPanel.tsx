// SPDX-License-Identifier: MIT
import { Ellipsis } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { offsetDays } from '../../calendar/events.ts';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import { foldSearchText } from '@plaindo/gtdtxt-core/rules/searchText';
import { Select } from '../../design/Select.tsx';
import type { ProjectCalendarStatus } from './projectCalendarPresentation.ts';
import './project-calendar-links.css';

type ProjectCalendarCandidate = { id: string; title: string; calendar: string; when: string; date: string };
type ProjectCalendarLinkRow = { id: string; title: string; calendar: string; when: string; color?: string; status?: ProjectCalendarStatus };

export type ProjectCalendarLinksPanelProps = {
  projectTitle: string;
  choosing: boolean;
  closeChooser: () => void;
  trigger: RefObject<HTMLElement | null>;
  candidates: readonly ProjectCalendarCandidate[];
  links: readonly ProjectCalendarLinkRow[];
  onLink: (ids: readonly string[]) => Promise<void>;
  onUnlink: (id: string) => Promise<void>;
  message?: string;
};

const ranges = [
  { value: '30', label: 'Next 30 days' },
  { value: '90', label: 'Next 90 days' },
  { value: '365', label: 'Next 12 months' },
] as const;

const failure = (error: unknown) => error instanceof Error && error.message ? error.message : 'The calendar link could not be saved. Try again.';

export function ProjectCalendarLinksPanel({ projectTitle, candidates, links, onLink, onUnlink, message, choosing, closeChooser, trigger }: ProjectCalendarLinksPanelProps) {
  const heading = useId();
  const list = useRef<HTMLUListElement>(null);
  const [removing, setRemoving] = useState<string>();
  const [error, setError] = useState<string>();

  async function unlink(id: string, index: number) {
    if (removing) return;
    setRemoving(id);
    setError(undefined);
    try {
      await onUnlink(id);
      // The parent removes the row; move focus to the row that took its place, or back to the trigger.
      requestAnimationFrame(() => {
        const buttons = list.current?.querySelectorAll<HTMLElement>('.project-calendar-row-menu summary');
        const next = buttons?.[Math.min(index, buttons.length - 1)];
        (next ?? trigger.current)?.focus({ preventScroll: true });
      });
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setRemoving(undefined);
    }
  }

  return <section className="project-calendar" aria-labelledby={links.length ? heading : undefined}>
    {links.length > 0 && <h2 id={heading}>Linked events</h2>}
    {links.length > 0 && <ul ref={list} className="project-calendar-links" aria-label="Linked events">
      {links.map((link, index) => {
        const warning = link.status === 'missing' ? 'Not found in calendar' : link.status === 'unverified' ? 'Can’t check calendar' : undefined;
        const when = link.status === 'today' ? `Today, ${link.when === 'All day' ? 'all day' : link.when}` : link.when;
        return <li key={link.id} className="project-calendar-link" style={{ '--linked-event-color': link.color } as CSSProperties}
          aria-busy={removing === link.id || undefined}>
          <span className="project-calendar-link-text">
            <strong>{link.title}</strong>
            <small>{warning ? 'Last known · ' : ''}{when} · {link.calendar}</small>
            {warning && <small className="project-calendar-source-status" data-status={link.status}>{warning}</small>}
          </span>
          <details className="row-menu project-calendar-row-menu">
            <summary aria-label={`More actions for ${link.title}`}><Ellipsis aria-hidden size={20} /></summary>
            <div className="row-menu-content">
              <button type="button" className="text-button" disabled={!!removing} onClick={(event) => {
                const menu = event.currentTarget.closest('details');
                if (menu) {
                  menu.open = false;
                  menu.querySelector('summary')?.focus();
                }
                void unlink(link.id, index);
              }}>Remove from project</button>
            </div>
          </details>
        </li>;
      })}
    </ul>}
    {(error ?? message) && <p className="project-calendar-message" role={error ? 'alert' : 'status'}>{error ?? message}</p>}
    {choosing && <ProjectCalendarChooser projectTitle={projectTitle} candidates={candidates} onLink={onLink}
      onClose={() => {
        closeChooser();
        requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
      }} />}
  </section>;
}

function ProjectCalendarChooser({ projectTitle, candidates, onLink, onClose }: {
  projectTitle: string;
  candidates: readonly ProjectCalendarCandidate[];
  onLink: (ids: readonly string[]) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const review = useRef<HTMLButtonElement>(null);
  const title = useId();
  const projectLabel = useId();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [calendar, setCalendar] = useState('');
  const [range, setRange] = useState<string>(ranges[0].value);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [wide] = useState(() => !window.matchMedia('(max-width: 600px)').matches);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const calendars = useMemo(() => [...new Set(candidates.map((candidate) => candidate.calendar))]
    .sort((first, second) => first.localeCompare(second)), [candidates]);
  // Selections survive filter changes; only IDs that are still offered count toward Link.
  const chosen = useMemo(() => candidates.filter((candidate) => selected.has(candidate.id)), [candidates, selected]);
  const folded = foldSearchText(query.trim());
  const today = localDate();
  const until = offsetDays(today, Number(range));
  const matches = reviewing ? chosen : candidates.filter((candidate) =>
    candidate.date >= today && candidate.date <= until && (!calendar || candidate.calendar === calendar) &&
    foldSearchText(candidate.title).includes(folded)).sort((first, second) => first.date.localeCompare(second.date));
  const count = `${chosen.length} selected`;
  const empty = reviewing ? 'No events selected.'
    : folded ? 'No matching events. Try another calendar or date range.' : 'No events in this period. Try another calendar or date range.';

  function filtered(update: () => void) {
    update();
    setReviewing(false);
  }

  function toggle(id: string, checked: boolean, index: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
    if (reviewing && !checked) {
      // The unchecked row leaves the review list; keep focus at the same position.
      requestAnimationFrame(() => {
        const boxes = results.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
        (boxes?.[Math.min(index, boxes.length - 1)] ?? review.current)?.focus({ preventScroll: true });
      });
    }
  }

  async function link() {
    if (busy || !chosen.length) return;
    setBusy(true);
    setError(undefined);
    try {
      await onLink(chosen.map(({ id }) => id));
      onClose();
    } catch (caught) {
      setError(failure(caught));
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="project-calendar-dialog" aria-labelledby={title} aria-describedby={projectLabel} aria-busy={busy || undefined}
    onCancel={(event) => {
      event.preventDefault();
      if (!busy) onClose();
    }}>
    <div className="project-calendar-dialog-content">
      <div className="project-calendar-dialog-heading">
        <h2 id={title}>Link to project</h2>
        <button type="button" className="project-calendar-close" aria-label="Close" disabled={busy} data-android-back
          onClick={onClose}>×</button>
      </div>
      <p className="quiet-text" id={projectLabel}>{projectTitle}</p>
      <div className="project-calendar-filters">
        <label htmlFor={searchId}>Event title
          <input id={searchId} type="search" placeholder="Search by title" autoFocus={wide} value={query}
            onChange={(event) => { const value = event.currentTarget.value; filtered(() => setQuery(value)); }} />
        </label>
        <div className="project-calendar-field">
          <span aria-hidden>Calendar</span>
          <Select label="Calendar" value={calendar} onChange={(value) => filtered(() => setCalendar(value))}>
            <option value="">All calendars</option>
            {calendars.map((name) => <option key={name} value={name}>{name}</option>)}
          </Select>
        </div>
        <div className="project-calendar-field">
          <span aria-hidden>When</span>
          <Select label="When" value={range} onChange={(value) => filtered(() => setRange(value))}>
            {ranges.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </div>
      </div>
      <p className="project-calendar-empty" aria-live="polite" hidden={matches.length > 0}>{empty}</p>
      <div ref={results} className="project-calendar-results" role="group" aria-label="Matching events">
        {matches.map((candidate, index) => <label key={candidate.id} className="project-calendar-result">
          <input type="checkbox" checked={selected.has(candidate.id)} disabled={busy}
            onChange={(event) => toggle(candidate.id, event.currentTarget.checked, index)} />
          <span>
            <strong>{candidate.title}</strong>
            <small>{candidate.when} · {candidate.calendar}</small>
          </span>
        </label>)}
      </div>
      {error && <p className="project-calendar-error" role="alert">{error}</p>}
    </div>
    <footer className="project-calendar-footer">
      {!chosen.length && !reviewing && <span className="quiet-text">Events stay in their calendars.</span>}
      <button hidden={!chosen.length && !reviewing} ref={review} type="button" className="project-calendar-review" aria-pressed={reviewing}
        disabled={busy || (!chosen.length && !reviewing)} onClick={() => setReviewing((value) => !value)}>
        <span>{reviewing ? 'Back to results' : count}</span>
        {reviewing && <small>{count}</small>}
      </button>
      <div className="project-calendar-actions">
        <button type="button" className="project-calendar-cancel" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="primary project-calendar-submit" disabled={busy || !chosen.length}
          aria-busy={busy || undefined} onClick={() => void link()}>
          {chosen.length ? `Link ${chosen.length} ${chosen.length === 1 ? 'event' : 'events'}` : 'Link events'}
        </button>
      </div>
    </footer>
  </dialog>;
}
