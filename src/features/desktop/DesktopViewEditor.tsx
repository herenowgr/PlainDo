// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { Archive, Bell, Bookmark, CalendarDays, ClipboardCheck, Compass, Folder, Hourglass, House, Inbox, Layers, ListChecks, BookOpen, Tag, Zap } from 'lucide-react';
import { useState } from 'react';
import { energyLevels, isEnergyContext } from '../../core/rules/energy.ts';
import { sortOptions, viewColors } from '../../core/rules/views.ts';
import type { CustomView, ViewFilters } from '../../core/rules/views.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { useModalDialog } from '../useModalDialog.ts';

const icons = {
  List: [ListChecks, 'list'], Bookmark: [Bookmark, 'star'], Focus: [Zap, 'bolt'], Inbox: [Inbox, 'inbox'],
  Folder: [Folder, 'briefcase'], Calendar: [CalendarDays, 'calendar'], Home: [House, 'home'], Clock: [Hourglass, 'hourglass'],
  Reference: [BookOpen, 'book'], Checklist: [ClipboardCheck, 'list'], Reminder: [Bell, 'flag'], Context: [Tag, 'target'],
  Compass: [Compass, 'target'], Layers: [Layers, 'layers'], Archive: [Archive, 'layers'],
} as const;
export type DesktopViewIcon = keyof typeof icons;
export const desktopViewIcon = (key?: DesktopViewIcon) => key ? icons[key]?.[0] : undefined;
const path = '.gtd/windows-view-icons.json';

function parseIcons(text?: string): Record<string, DesktopViewIcon> {
  const parsed = text ? JSON.parse(text) as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, DesktopViewIcon] =>
    typeof entry[1] === 'string' && Object.hasOwn(icons, entry[1])));
}

export async function savedDesktopViewIcons(service: AttachmentService) {
  const result = await service.readText(path);
  if (result.status === 404) return {};
  if (result.status !== 200 || result.malformed) throw new Error('The saved view icons could not be opened.');
  return parseIcons(result.text);
}

export async function writeDesktopViewIcon(service: AttachmentService, id: string, icon?: DesktopViewIcon) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await service.readText(path);
    if (result.status !== 404 && (result.status !== 200 || !result.etag || result.malformed)) throw new Error('The saved view icons could not be opened.');
    const saved = parseIcons(result.text);
    if (saved[id] === icon) return saved;
    if (icon) saved[id] = icon;
    else delete saved[id];
    const written = await service.writeText(path, `${JSON.stringify(saved, null, 2)}\n`, result.etag ? { etag: result.etag } : { create: true });
    if (written.status === 412) continue;
    if (written.status >= 200 && written.status < 300) return saved;
    throw new Error('The view icon could not be saved.');
  }
  throw new Error('View icons changed while saving. Try again.');
}

export function DesktopViewEditor({ view, filters, savedIcon, contexts, views, save, close, remove }: {
  view?: CustomView;
  filters?: ViewFilters;
  savedIcon?: DesktopViewIcon;
  contexts: readonly string[];
  views: readonly CustomView[];
  save: (view: CustomView, icon?: DesktopViewIcon) => Promise<boolean | undefined>;
  close: () => void;
  remove: () => void;
}) {
  const [id] = useState(() => view?.id ?? crypto.randomUUID());
  const [name, setName] = useState(view?.name ?? '');
  const [criteria, setCriteria] = useState<ViewFilters>(view?.filters ?? filters ?? { sources: ['todo.txt'], availableOnly: true });
  const [icon, setIcon] = useState<DesktopViewIcon | undefined>(savedIcon ?? (!view ? 'List' : undefined));
  const [color, setColor] = useState<CustomView['color']>(view?.color ?? 'petrol');
  const [pinned, setPinned] = useState(view?.pinned ?? true);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const modal = useModalDialog(trigger);

  return <dialog className="desktop-move-dialog desktop-view-dialog" aria-labelledby="desktop-view-title" ref={modal} onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!busy) close();
  }}>
    <h2 id="desktop-view-title">{view ? 'Edit view' : 'Save view'}</h2>
    <form className="desktop-move-form" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      const title = name.trim();
      if (!title || views.some((entry) => entry.id !== id && entry.name === title)) {
        setProblem(title ? 'A view with that name already exists.' : 'Enter a name for this view.');
        event.currentTarget.querySelector('input')?.focus();
        return;
      }
      setProblem('');
      setBusy(true);
      void save({ id, name: title, icon: icon ? icons[icon][1] : view?.icon ?? 'list', color, pinned, filters: criteria }, icon)
        .then((saved) => { if (!saved) setProblem('The view could not be saved. Try again.'); })
        .catch((failure) => setProblem(failure instanceof Error ? failure.message : 'The view could not be saved.'))
        .finally(() => setBusy(false));
    }}>
      <label>Name<input value={name} onChange={(event) => setName(event.currentTarget.value)} placeholder="Quick wins" required autoFocus /></label>
      <label>Context<select value={criteria.context ?? ''} onChange={(event) => setCriteria({ ...criteria, context: event.currentTarget.value || undefined })}>
        <option value="">Any</option>{[...new Set([...contexts, ...(criteria.context ? [criteria.context] : [])])].map((tag) => <option key={tag} value={tag}>@{tag}</option>)}
      </select></label>
      <label>Time<select value={criteria.maxEstimate ?? ''} onChange={(event) => setCriteria({ ...criteria, maxEstimate: Number(event.currentTarget.value) || undefined })}>
        <option value="">Any</option>{[5, 15, 30, 60].map((time) => <option key={time} value={time}>{time === 60 ? '1 hour' : `${time} min`}</option>)}
      </select></label>
      <label>Energy<select value={criteria.energy ?? ''} onChange={(event) => {
        const selected = event.currentTarget.value;
        setCriteria({ ...criteria, energy: isEnergyContext(selected) ? selected : undefined });
      }}><option value="">Any</option>{energyLevels.map(({ label, context }) => <option key={context} value={context}>{label}</option>)}</select></label>
      <details><summary>Icon · {icon ?? 'Current icon'}</summary><div className="desktop-view-icons" role="group" aria-label="View icon">
        {(Object.keys(icons) as DesktopViewIcon[]).map((value) => {
          const Icon = icons[value][0];
          return <label key={value}><input type="radio" name="icon" checked={icon === value} onChange={() => setIcon(value)} />
            <span><Icon aria-hidden size="1.05em" />{value}</span></label>;
        })}
      </div></details>
      <details><summary>More details</summary>
        <label>Sort<select value={criteria.sort ?? 'default'} onChange={(event) => setCriteria({ ...criteria, sort: event.currentTarget.value as ViewFilters['sort'] })}>
          {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Color<select value={color} onChange={(event) => setColor(event.currentTarget.value as CustomView['color'])}>
          {Object.entries(viewColors).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="desktop-view-pin"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.currentTarget.checked)} />Pin to Home</label>
      </details>
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="desktop-move-actions">
        <button type="submit" className="primary" disabled={busy}>Save</button>
        <button type="button" className="desktop-plain-button" data-android-back disabled={busy} onClick={close}>Cancel</button>
        {view && <button type="button" className="desktop-plain-button" disabled={busy} onClick={() => deleting ? remove() : setDeleting(true)}>
          {deleting ? 'Confirm delete view' : 'Delete view'}
        </button>}
      </div>
    </form>
  </dialog>;
}
