// SPDX-License-Identifier: MIT
import { Archive, Bell, Bookmark, CalendarDays, ClipboardCheck, Compass, Folder, Hourglass, House, Inbox, Layers, ListChecks, BookOpen, Tag, Zap } from 'lucide-react';
import { useRef, useState } from 'react';
import { EditorDelete } from '../../design/EditorDelete.tsx';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { viewColors } from '../../core/rules/views.ts';
import type { CustomView, ViewFilters } from '../../core/rules/views.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { FilterFields, SortField } from '../inbox/ViewFilters.tsx';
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

function displayIcons(saved: Record<string, unknown>): Record<string, DesktopViewIcon> {
  return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, DesktopViewIcon] =>
    typeof entry[1] === 'string' && Object.hasOwn(icons, entry[1])));
}

export async function savedDesktopViewIcons(service: AttachmentService) {
  const result = await service.readText(path);
  if (result.status === 404) return {};
  if (result.status !== 200 || result.malformed) throw new Error('The saved view icons could not be opened.');
  return displayIcons(result.text ? JSON.parse(result.text) : {});
}

export async function writeDesktopViewIcon(service: AttachmentService, id: string, icon?: DesktopViewIcon) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await service.readText(path);
    if (result.status !== 404 && (result.status !== 200 || !result.etag || result.malformed)) throw new Error('The saved view icons could not be opened.');
    // Keep every other entry, also an icon from a newer PlainDo that this version cannot show.
    const saved = (result.text ? JSON.parse(result.text) : {}) as Record<string, unknown>;
    if (saved[id] === icon) return displayIcons(saved);
    if (icon) saved[id] = icon;
    else delete saved[id];
    const written = await service.writeText(path, `${JSON.stringify(saved, null, 2)}\n`, result.etag ? { etag: result.etag } : { create: true });
    if (written.status === 412) continue;
    if (written.status >= 200 && written.status < 300) return displayIcons(saved);
    throw new Error('The view icon could not be saved.');
  }
  throw new Error('View icons changed while saving. Try again.');
}

export function DesktopViewEditor({ view, filters, savedIcon, records, contexts, views, save, close, remove }: {
  view?: CustomView;
  filters?: ViewFilters;
  savedIcon?: DesktopViewIcon;
  records: readonly LocatedRecord[];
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
      void save({ id, name: title, icon: icon ? icons[icon][1] : view?.icon ?? 'list', color, pinned, filters: criteria }, icon)
        .then((saved) => { if (!saved) setProblem('The view could not be saved. Try again.'); })
        .catch((failure) => setProblem(failure instanceof Error ? failure.message : 'The view could not be saved.'))
        .finally(() => setBusy(false));
    }}>
      <label>Name<input value={name} onChange={(event) => setName(event.currentTarget.value)} placeholder="Quick wins" required autoFocus /></label>
      <FilterFields records={records} filters={criteria} energy additionalContexts={contexts} sortPicker={false} onChange={setCriteria} />
      <details><summary>Icon · {icon ?? 'Current icon'}</summary><div className="desktop-view-icons" role="group" aria-label="View icon">
        {(Object.keys(icons) as DesktopViewIcon[]).map((value) => {
          const Icon = icons[value][0];
          return <label key={value}><input type="radio" name="icon" checked={icon === value} onChange={() => setIcon(value)} />
            <span><Icon aria-hidden size="1.05em" />{value}</span></label>;
        })}
      </div></details>
      <details><summary>More details</summary>
        <SortField value={criteria.sort} onChange={(sort) => setCriteria({ ...criteria, sort })} />
        <label>Color<select value={color} onChange={(event) => setColor(event.currentTarget.value as CustomView['color'])}>
          {Object.entries(viewColors).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="desktop-view-pin"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.currentTarget.checked)} />Pin to Home</label>
      </details>
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="desktop-move-actions editor-actions">
        {deleting ? <>
          <button type="button" className="desktop-plain-button" data-android-back ref={(button) => button?.focus()} onClick={cancel}>Cancel</button>
          <button type="button" className="primary danger-button" onClick={remove}>Confirm delete view</button>
        </> : <>
          {view && <EditorDelete label="Delete view" buttonRef={deleteButton} disabled={busy} onClick={() => setDeleting(true)} />}
          <button type="button" className="desktop-plain-button" data-android-back disabled={busy} onClick={cancel}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>Save</button>
        </>}
      </div>
    </form>
  </dialog>;
}
