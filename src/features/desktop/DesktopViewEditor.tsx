// SPDX-License-Identifier: MIT
import { Archive, Bell, Bookmark, CalendarDays, ClipboardCheck, Compass, Folder, Hourglass, House, Inbox, Layers, ListChecks, BookOpen, Tag, Zap } from 'lucide-react';
import { useRef, useState } from 'react';
import { EditorDelete } from '../../design/EditorDelete.tsx';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { viewColors } from '@plaindo/gtdtxt-core/rules/views';
import type { CustomView, ViewFilters } from '@plaindo/gtdtxt-core/rules/views';
import { viewIconDefaults } from '../../application/desktopViewIcons.ts';
import type { DesktopViewIcon } from '../../application/desktopViewIcons.ts';
import { DeleteViewDialog } from '../inbox/DeleteViewDialog.tsx';
import { FilterFields, filterSummary } from '../inbox/ViewFilters.tsx';
import { useModalDialog } from '../useModalDialog.ts';

export { savedDesktopViewIcons, writeDesktopViewIcon } from '../../application/desktopViewIcons.ts';
export type { DesktopViewIcon } from '../../application/desktopViewIcons.ts';

const icons = {
  List: ListChecks, Bookmark: Bookmark, Focus: Zap, Inbox: Inbox, Folder: Folder,
  Calendar: CalendarDays, Home: House, Clock: Hourglass, Reference: BookOpen, Checklist: ClipboardCheck,
  Reminder: Bell, Context: Tag, Compass: Compass, Layers: Layers, Archive: Archive,
} as const;
export const desktopViewIcon = (key?: DesktopViewIcon) => key ? icons[key] : undefined;

export function DesktopViewEditor({ view, filters, savedIcon, records, contexts, views, save, close, remove }: {
  view?: CustomView;
  filters?: ViewFilters;
  savedIcon?: DesktopViewIcon;
  records: readonly LocatedRecord[];
  contexts: readonly string[];
  views: readonly CustomView[];
  save: (view: CustomView, icon?: DesktopViewIcon) => Promise<boolean | undefined>;
  close: () => void;
  remove: () => Promise<boolean | undefined>;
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
  const deleteButton = useRef<HTMLButtonElement>(null);
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const modal = useModalDialog(trigger);

  function cancel() {
    if (busy) return;
    if (!deleting) { close(); return; }
    setDeleting(false);
    requestAnimationFrame(() => deleteButton.current?.focus());
  }

  return <dialog className="desktop-move-dialog desktop-view-dialog" aria-labelledby="desktop-view-title" ref={modal} onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }}>
    <h2 id="desktop-view-title">{view ? 'Edit view' : filters ? 'Save view' : 'New view'}</h2>
    <form className="desktop-move-form" onSubmit={(event) => {
      event.preventDefault();
      if (busy || deleting) return;
      const title = name.trim();
      if (!title || views.some((entry) => entry.id !== id && entry.name === title)) {
        setProblem(title ? 'A view with that name already exists.' : 'Enter a name for this view.');
        event.currentTarget.querySelector('input')?.focus();
        return;
      }
      setProblem('');
      setBusy(true);
      void save({ id, name: title, icon: icon ? viewIconDefaults[icon] : view?.icon ?? 'list', color, pinned, filters: criteria }, icon)
        .then((saved) => { if (!saved) setProblem('The view could not be saved. Try again.'); })
        .catch((failure) => setProblem(failure instanceof Error ? failure.message : 'The view could not be saved.'))
        .finally(() => setBusy(false));
    }}>
      <label>Name<input value={name} onChange={(event) => setName(event.currentTarget.value)} placeholder="Quick wins" required autoFocus /></label>
      <details>
        <summary>Filters and sort</summary>
        <FilterFields records={records} filters={criteria} energy additionalContexts={contexts} onChange={setCriteria} />
      </details>
      <p className="view-criteria">{filterSummary(criteria)}</p>
      <label className="desktop-view-pin"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.currentTarget.checked)} />Pin to Home</label>
      <details><summary>Appearance</summary><div className="desktop-view-icons" role="group" aria-label="View icon">
        {(Object.keys(viewIconDefaults) as DesktopViewIcon[]).map((value) => {
          const Icon = icons[value];
          return <label key={value}><input type="radio" name="icon" checked={icon === value} onChange={() => setIcon(value)} />
            <span><Icon aria-hidden size="1.05em" />{value}</span></label>;
        })}
      </div>
        <label>Color<select value={color} onChange={(event) => setColor(event.currentTarget.value as CustomView['color'])}>
          {Object.entries(viewColors).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      </details>
      {problem && <p className="error" role="alert">{problem}</p>}
      {view && <EditorDelete label="Delete view" buttonRef={deleteButton} disabled={busy} onClick={() => setDeleting(true)} />}
      <div className="desktop-move-actions editor-actions">
        <button type="button" className="desktop-plain-button" data-android-back disabled={busy} onClick={cancel}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>Save</button>
      </div>
    </form>
    {deleting && view && <DeleteViewDialog name={view.name} cancel={cancel} remove={remove} />}
  </dialog>;
}
