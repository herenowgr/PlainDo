// SPDX-License-Identifier: MIT
import { Search } from 'lucide-react';
import { BackButton } from '../../design/BackButton.tsx';
import { isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import { MyViews, SavedViewScreen, ViewEditor } from './QueryScreens.tsx';
import { isDesktop } from '../../platform/windows.ts';
import { DesktopFilters } from '../desktop/DesktopFilters.tsx';
import { DesktopViewEditor, desktopViewIcon, writeDesktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import { list } from './page.ts';
import { RecordList } from './RecordList.tsx';
import type { CollectionShell } from './useCollectionShell.ts';

export function DesktopViewForm({ model }: { model: CollectionShell['views'] }) {
  const { page, activeView, desktopViewIcons, records, views, savedContexts, navigate, attachments, setDesktopViewIcons,
    saveViews } = model;
  if (page.kind !== 'views' || !page.editing) return null;
  return (
    <DesktopViewEditor key={page.id ?? 'new'} view={activeView}
      savedIcon={activeView && desktopViewIcons[activeView.id]} filters={page.filters} records={records} views={views}
      contexts={savedContexts.filter((name) => !isEnergyContext(name))}
      close={() => navigate(page.origin ?? { kind: 'views', id: activeView?.id })}
      save={async (view, icon) => {
        if (attachments) setDesktopViewIcons(await writeDesktopViewIcon(attachments, view.id, icon));
        return saveViews(views.some((entry) => entry.id === view.id) ? views.map((entry) => entry.id === view.id ? view : entry) : [...views, view],
          { kind: 'views' });
      }} remove={() => saveViews(views.filter(({ id }) => id !== activeView?.id), { kind: 'views' })} />
  );
}

export function ViewsPage({ model }: { model: CollectionShell['views'] }) {
  const { page, activeView, navigate, records, matchRecords, editorFooter, saveViews, views, explainAvailability,
    openResult, desktopViewIcons, viewsOrigin } = model;
  if (page.kind !== 'views') return null;
  return <>
    {!page.editing && activeView && (
      <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: { kind: 'views', id: page.id } })}>
        <Search aria-hidden size={18} /> Search
      </button>
    )}
    {page.editing ? (
      <ViewEditor key={page.id ?? 'new'} view={activeView} initialFilters={page.filters} records={records} matchRecords={matchRecords} actionsTarget={editorFooter}
        onCancel={() => navigate(page.origin ?? { kind: 'views', id: activeView?.id })}
        onSave={(view) => void saveViews(activeView ? views.map((entry) => entry.id === view.id ? view : entry) : [...views, view],
          { kind: 'views', id: view.id })}
        onDelete={() => saveViews(views.filter(({ id }) => id !== activeView?.id), { kind: 'views' })} />
    ) : activeView ? (
      <SavedViewScreen view={activeView} matchRecords={matchRecords} explainAvailability={explainAvailability} onOpen={(item) => openResult(item, page)}
        onBack={() => navigate({ kind: 'views' })} onEdit={() => navigate({ ...page, editing: true })} />
    ) : (
      <MyViews views={views} matchRecords={matchRecords} iconFor={isDesktop ? (id) => desktopViewIcon(desktopViewIcons[id]) : undefined} onOpen={(view) => navigate({ kind: 'views', id: view.id })}
        onNew={() => navigate({ kind: 'views', editing: true })} onReorder={(next) => void saveViews(next)}
        onDelete={(view) => saveViews(views.filter(({ id }) => id !== view.id))}
        onBack={() => navigate(isDesktop ? viewsOrigin.current : list('Home'))} onSearch={() => navigate({ kind: 'search', from: page })} />
    )}
  </>;
}

export function ContextResults({ model }: { model: CollectionShell['views'] }) {
  const { desktopContext, actions, contextFilters, selectRows, navigate, setFilterSlot, voice, filterSlot,
    setContextFilters, today, archiveLimit, edit, launchReview, move, addSubtask, lifecycle } = model;
  if (!desktopContext) return null;
  const contextRows = actions.next.filter(({ record }) => record.contexts.includes(desktopContext.name));
  const selectedContextFilters = contextFilters[desktopContext.name] ?? {};
  const contextMatches = selectRows(contextRows, selectedContextFilters);
  return (
    <section className="query-screen">
      <BackButton data-list-back onClick={() => navigate(list('Home'))}>Back to Home</BackButton>
      <div className="title-row">
        <h1 tabIndex={-1}>@{desktopContext.name}</h1>
        <span className="desktop-filter-slot" ref={setFilterSlot} />
        <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: desktopContext })}>
          <Search aria-hidden size={18} /> Search
        </button>
        <button type="button" className="primary desktop-new-item" {...voice.newItem(() => navigate({
          kind: 'editor', from: 'Next Actions', destination: 'todo.txt', initialContext: desktopContext.name, returnTo: desktopContext,
        }))}>New Item</button>
        {voice.control}
      </div>
      <DesktopFilters key={desktopContext.name} slot={filterSlot} label="Action filters" filters={selectedContextFilters} records={contextRows} matches={contextMatches.length}
        onChange={(filters) => setContextFilters({ ...contextFilters, [desktopContext.name]: filters })}
        onSave={() => navigate({ kind: 'views', editing: true, origin: desktopContext,
          filters: { ...selectedContextFilters, sources: ['todo.txt'], availableOnly: true, context: desktopContext.name } })} />
      {contextMatches.length > 0 && <RecordList page="Next Actions" rows={contextMatches} today={today}
        useDefaultOrder={!selectedContextFilters.sort || selectedContextFilters.sort === 'default'}
        archiveLimit={archiveLimit} onShowMoreArchive={() => undefined}
        edit={(item) => edit(item, 'Next Actions', undefined, desktopContext)}
        openReview={(item) => void launchReview(desktopContext, item)}
        move={(item, copy) => move(item, 'Next Actions', undefined, desktopContext, copy)}
        addSubtask={(item) => addSubtask(item, 'Next Actions', undefined, desktopContext)}
        lifecycle={(item, action) => lifecycle(item, action, 'Next Actions', undefined, desktopContext)} />}
    </section>
  );
}
