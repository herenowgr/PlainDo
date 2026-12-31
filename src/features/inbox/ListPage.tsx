// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { ArrowLeft, CalendarDays, ChevronRight, Search, Settings } from 'lucide-react';
import { BackButton } from '../../design/BackButton.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { canReopenAsDuplicate, retainOccurrenceProof, sortArchiveText } from '../../application/recordLifecycle.ts';
import { closedRowsForList } from '../../application/recordScreenData.ts';
import { isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import { recordKey } from '../../core/rules/relationships.ts';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { androidMailReference } from '../../platform/androidApp.ts';
import { HorizonsView } from '../horizons/HorizonsView.tsx';
import { formatListDate } from '../calendar/dayLabels.ts';
import { FilterChip, FilterFields, FilterPanel } from './ViewFilters.tsx';
import { isDesktop } from '../../platform/windows.ts';
import { DesktopFilters } from '../desktop/DesktopFilters.tsx';
import { DesktopReference } from '../desktop/DesktopReference.tsx';
import { relocateDesktopFile } from '../desktop/relocateFile.ts';
import { invalidLeadingDateLabels } from '../../application/recordDiagnostics.ts';
import { list } from './page.ts';
import { archiveBatchSize, RecordList } from './RecordList.tsx';
import { RecordRow } from './RecordRow.tsx';
import { RowActions } from './RowActions.tsx';
import { closeRowMenus } from './rowMenuFocus.ts';
import { captureStart } from './CaptureForm.tsx';
import { closedRecordPriority, closedLabel, ClosedRecordDiagnostics } from './ClosedRecordDiagnostics.tsx';
import { listTitle } from './listLabels.ts';
import type { CollectionShell } from './useCollectionShell.ts';

export function ListPageBody({ model }: { model: CollectionShell['lists'] }) {
  const { actionAvailability, horizonRecords, today, projectOrigin, navigate, edit, move, addSubtask, lifecycle,
    currentList, allActiveProjectsCovered, projectCoverageMessage, setUncoveredProjectsOnly, hasListFilters,
    updateListOptions, activeFilters, projectAvailabilityFilter, shell, areaFocusKey, horizons, listResults,
    linkProjectToHorizon, showUncoveredProjects, uncoveredProjects, desktopEditor, editingItem, listRows,
    archiveLimit, setArchiveLimit, fromReview, page, leaveList, launchReview, actions } = model;
  function renderHorizonRecords(keys: readonly string[]) {
    return <ul className="records">{keys.flatMap((key) => {
      const row = actionAvailability.get(key) ?? horizonRecords.get(key);
      if (!row) return [];
      return <RecordRow key={key} row={row} today={today} compact={row.file === 'todo.txt'}
        edit={(item) => {
          if (item.file === 'projects.txt') {
            projectOrigin.current = list('horizons.txt');
            navigate({ kind: 'project', raw: item.raw });
          } else edit(item, 'horizons.txt');
        }}
        move={(item) => move(item, 'horizons.txt')}
        addSubtask={(item) => addSubtask(item, 'horizons.txt')}
        lifecycle={(item, action) => lifecycle(item, action, 'horizons.txt')} />;
    })}</ul>;
  }

  if (!currentList || currentList === 'Home') return null;
  return <>
    {allActiveProjectsCovered ? <div className="empty">
      <p>{projectCoverageMessage}</p>
      <button type="button" className="text-button" onClick={() => {
        setUncoveredProjectsOnly(false);
        if (hasListFilters) updateListOptions('projects.txt', { sort: activeFilters.sort });
        (projectAvailabilityFilter.current ?? shell.current?.querySelector<HTMLButtonElement>('.filter-trigger'))?.focus();
      }}>Show all projects</button>
    </div> : currentList === 'horizons.txt' ? <HorizonsView key={areaFocusKey} initialFocusKey={areaFocusKey} desktop={isDesktop} nodes={horizons}
      altitudeKeys={new Set(listResults.map(recordKey))} renderRecords={renderHorizonRecords} linkProject={linkProjectToHorizon} /> : <RecordList
      page={currentList}
      rows={showUncoveredProjects ? uncoveredProjects : listResults}
      currentRecord={desktopEditor && currentList === 'inbox.txt' && editingItem?.file === 'inbox.txt' ? recordKey(editingItem) : undefined}
      emptyMessage={showUncoveredProjects
        ? listRows.length ? 'No projects match this filter.' : 'No active projects.'
        : undefined}
      archiveLimit={archiveLimit}
      onShowMoreArchive={() => setArchiveLimit((limit) => limit + archiveBatchSize)}
      useDefaultOrder={!activeFilters.sort || activeFilters.sort === 'default'}
      clearFilters={hasListFilters && (currentList !== 'Next Actions' || listRows.length > 0)
        ? () => updateListOptions(currentList, { sort: activeFilters.sort }) : undefined}
      today={today}
      openReview={(item) => {
        if (fromReview && page.kind === 'list') leaveList(page, 'Home');
        else void launchReview(page, item);
      }}
      edit={(item) => {
        if (currentList === 'projects.txt') {
          projectOrigin.current = null;
          navigate({ kind: 'project', raw: item.raw });
        }
        else edit(item, currentList);
      }}
      editProject={isDesktop && currentList === 'projects.txt' ? (item) => edit(item, currentList) : undefined}
      move={(item, copy) => move(item, currentList, undefined, undefined, copy)}
      addSubtask={(item) => addSubtask(item, currentList)}
      lifecycle={(item, action) => lifecycle(item, action, currentList)}
      openAll={actions.all.length ? () => navigate({ ...list('todo.txt'), backTo: 'Next Actions' }) : undefined}
    />}
  </>;
}

export function DesktopList({ model }: { model: CollectionShell['lists'] }) {
  const { currentList, attachments, referenceFiles, setReferenceFiles, journal, records, store, receive, subset,
    filterSlot, activeFilters, visibleRows, savedContexts, listResults, updateListOptions, navigate, listRows,
    showUncoveredProjects, uncoveredProjects, isProjectsList, uncoveredProjectsOnly, setUncoveredProjectsOnly,
    projectAvailabilityFilter } = model;
  if (!currentList || currentList === 'Home') return null;
  const referenceViews = currentList === 'reference.txt' && attachments && <>
    <button type="button" className="desktop-filter-button" aria-pressed={!referenceFiles} onClick={() => setReferenceFiles(false)}>Records</button>
    <button type="button" className="desktop-filter-button" aria-pressed={referenceFiles} onClick={() => setReferenceFiles(true)}>Files</button>
  </>;
  return <>
    {referenceViews && referenceFiles && <div className="desktop-filter-tools">{referenceViews}</div>}
    {currentList === 'reference.txt' && referenceFiles && attachments && journal.webdav &&
      <DesktopReference service={attachments} endpoint={journal.webdav.account.endpoint} records={records} moveFile={(source, destination) => relocateDesktopFile({
        source, destination, endpoint: journal.webdav!.account.endpoint, service: attachments, store, receive,
      })} />}
    {!(currentList === 'reference.txt' && referenceFiles && attachments) && <>
      {!subset && currentList === 'Next Actions' && <DesktopFilters quick slot={filterSlot} label="Action filters" filters={activeFilters} records={visibleRows}
        contexts={savedContexts.filter((name) => !isEnergyContext(name))} matches={listResults.length}
        onChange={(filters) => updateListOptions(currentList, filters)}
        onSave={() => navigate({ kind: 'views', editing: true, origin: list(currentList),
          filters: { ...activeFilters, sources: ['todo.txt'], availableOnly: true } })} />}
      {!subset && currentList !== 'Next Actions' && <DesktopFilters key={currentList} slot={filterSlot} list quick={currentList === 'todo.txt'}
        label={`${listTitle(currentList)} filters`} energy={currentList === 'todo.txt'} archive={currentList === 'done.txt'}
        filters={activeFilters} records={listRows} matches={showUncoveredProjects ? uncoveredProjects.length : listResults.length}
        onChange={(filters) => updateListOptions(currentList, filters)}
        onSave={currentList === 'done.txt' ? undefined : () => navigate({ kind: 'views', editing: true, origin: list(currentList),
          filters: { ...activeFilters, sources: [currentList] } })}>
        {currentList === 'reference.txt' && referenceViews}
        {isProjectsList && <>
          <button type="button" className="desktop-filter-button" aria-pressed={!uncoveredProjectsOnly}
            onClick={() => setUncoveredProjectsOnly(false)}>All projects</button>
          <button type="button" className="desktop-filter-button" ref={projectAvailabilityFilter} aria-pressed={uncoveredProjectsOnly}
            onClick={() => setUncoveredProjectsOnly(true)}>Needs a next step ({uncoveredProjects.length})</button>
        </>}
      </DesktopFilters>}
      <ListPageBody model={model} />
    </>}
  </>;
}

export function ClosedRows({ model }: { model: CollectionShell['lists'] }) {
  const { currentList, subset, showUncoveredProjects, records, activeFilters, today, hasListFilters, archiveList, state,
    reviewProblems, reopenClosed, archiveLegacy } = model;
  const [expandedList, setExpandedList] = useState<typeof currentList>();
  const expanded = !!currentList && currentList === expandedList;
  // Desktop completes actions from Next Actions, so their closed copies stay within reach there.
  const closedSource = currentList === 'Next Actions' ? isDesktop ? 'todo.txt' : undefined
    : currentList && currentList !== 'Home' && currentList !== 'done.txt' ? currentList : undefined;
  const closedRows = closedSource && !subset && !showUncoveredProjects
    ? closedRowsForList(records, closedSource, activeFilters, today)
    : [];
  return <>
    {closedSource && closedRows.length > 0 && (
      <section key={closedSource} className="closed-list">
        <div className="title-row">
          <button type="button" className="text-button" aria-expanded={expanded}
            onClick={() => setExpandedList(expanded ? undefined : currentList)}>
            <ChevronRight size={16} aria-hidden />
            {closedRows.some((row) => row.record.status === 'cancelled') ? 'Closed' : 'Completed'}
          </button>
          {expanded && !hasListFilters && <button type="button" className="text-button"
            onClick={() => archiveList(closedSource, currentList ?? closedSource)}>Archive all ({closedRows.length})</button>}
        </div>
        {expanded && <ul className="records">
          {closedRows.map((row) => {
            const priority = closedRecordPriority(row);
            const proof = canReopenAsDuplicate(row) ? state.occurrences?.find((candidate) =>
              candidate.archived === row.raw && retainOccurrenceProof(records, candidate)) : undefined;
            const duplicate = canReopenAsDuplicate(row) && !proof;
            const mail = androidMailReference(row.record.description);
            const description = mail?.title ?? (row.record.description || row.raw);
            return (
              <li key={recordKey(row)} className="record-row">
                <div className="record-main">
                  <div className="record-summary">
                    <span className="record-title"><bdi>{description}</bdi></span>
                    <small className="record-metadata">
                      {mail && <span>Email · {mail.client}</span>}
                      <span>{closedLabel(row.record, today)}</span>
                      {duplicate && <span>The original stays completed.</span>}
                      {priority && <span data-tone="priority">({priority})</span>}
                      {row.record.creationDate && <span>Created {formatListDate(row.record.creationDate, today)}</span>}
                      {invalidLeadingDateLabels(row.record).map((label) => <span key={label}>{label}</span>)}
                    </small>
                    <ClosedRecordDiagnostics problems={reviewProblems.get(recordKey(row))} />
                  </div>
                </div>
                <div className="record-controls">
                  <button type="button" className="text-button" aria-label={`${duplicate ? 'Duplicate' : 'Reopen'} ${description}`}
                    onClick={() => reopenClosed(row, proof, duplicate)}>{duplicate ? 'Duplicate as new action' : 'Reopen'}</button>
                  <button type="button" className="text-button" aria-label={`Archive ${description}`} onClick={() => archiveLegacy(row)}>Archive</button>
                </div>
              </li>
            );
          })}
        </ul>}
      </section>
    )}
  </>;
}

function archiveActions(model: CollectionShell['lists']) {
  if (model.currentList !== 'done.txt') return null;
  const account = model.journal.webdav?.account;
  return <ArchiveActions key={JSON.stringify([account?.endpoint, account?.username])} model={model} />;
}

function ArchiveActions({ model }: { model: CollectionShell['lists'] }) {
  const [preview, setPreview] = useState<{ expected: string; sorted: string }>();
  const unchanged = preview?.expected === preview?.sorted;
  const close = () => setPreview(undefined);
  return <>
    <RowActions label="Archive actions">
      <button type="button" className="text-button" aria-haspopup="dialog" onClick={() => {
        closeRowMenus(undefined, true);
        const expected = model.state.collection['done.txt'];
        setPreview({ expected, sorted: sortArchiveText(expected) });
      }}>Sort done.txt by date…</button>
    </RowActions>
    {preview && <CompactDialog title="Sort done.txt by date?" onCancel={close}>
      {unchanged ? <p>No dated items need to move.</p> : <div className="archive-sort-copy">
        <p>This rewrites the whole file, including items hidden by filters.</p>
        <p>Sort by completion or cancellation date, oldest first. Items from the same day keep their order.</p>
        <p>Undated lines and comments stay in place.</p>
      </div>}
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back onClick={close}>{unchanged ? 'Close' : 'Cancel'}</button>
        {!unchanged && <button type="button" className="primary" onClick={() => {
          close();
          model.sortArchive(preview.expected, preview.sorted);
        }}>Sort file</button>}
      </div>
    </CompactDialog>}
  </>;
}

export function AndroidHeader({ model }: { model: CollectionShell['lists'] }) {
  const { currentList, newVersion, settingsOrigin, content, navigate, subset, hasListFilters, showUncoveredProjects,
    uncoveredProjects, listResults, activeFilters, listRows, updateListOptions, isProjectsList,
    setUncoveredProjectsOnly, uncoveredProjectsOnly, header, projectAreaRoute, fromReview, page, leaveList,
    syncPanel } = model;
  if (!currentList) return null;
  const settingsButton = (
    <button type="button" className={`text-button header-settings${newVersion ? ' new-version-dot' : ''}`}
      aria-label={newVersion ? 'Settings, new version available' : 'Settings'} data-open-settings onClick={() => {
      settingsOrigin.current = content.current?.scrollTop ?? 0;
      navigate({ kind: 'settings', from: currentList });
    }}>
      <Settings aria-hidden size={20} />
    </button>
  );

  const shortcutFilter = subset === 'overdue' ? 'Overdue' : subset === 'follow-ups' ? 'Follow-ups today'
    : showUncoveredProjects ? 'Needs a next step' : undefined;
  const mobileFilterPanel = !subset && currentList !== 'Home' && (
    <FilterPanel icon active={hasListFilters || showUncoveredProjects} resultCount={showUncoveredProjects ? uncoveredProjects.length : listResults.length}
      summary={currentList === 'Next Actions' || currentList === 'todo.txt' ? { filters: activeFilters, totalCount: listRows.length,
        onChange: (next) => updateListOptions(currentList, next) } : undefined} actions={<>
      <button type="button" className="text-button" onClick={() => {
        if (isProjectsList) setUncoveredProjectsOnly(false);
        updateListOptions(currentList, { sort: activeFilters.sort });
      }}>Clear filters</button>
      <button type="button" className="text-button" onClick={() => navigate({ kind: 'views', editing: true, origin: list(currentList),
        filters: { ...activeFilters, sources: [currentList === 'Next Actions' ? 'todo.txt' : currentList],
          availableOnly: currentList === 'Next Actions' || undefined } })}>Save as new view</button>
    </>}>
      {isProjectsList && <label className="project-availability-filter">
        <input type="checkbox" checked={uncoveredProjectsOnly} onChange={(event) => setUncoveredProjectsOnly(event.currentTarget.checked)} />
        Needs a next step ({uncoveredProjects.length})
      </label>}
      <FilterFields records={listRows} filters={activeFilters}
        energy={currentList === 'Next Actions' || currentList === 'todo.txt'} archive={currentList === 'done.txt'}
        onChange={(next) => updateListOptions(currentList, next)} />
    </FilterPanel>
  );
  return (
    <header className="page-header" ref={header}>
      {currentList !== 'Home' ? <div className="list-bar">
        {!fromReview && <button type="button" className="text-button" data-android-back={projectAreaRoute ? true : undefined}
          aria-label={projectAreaRoute ? 'Back to project' : page.kind === 'list' && page.backTo ? 'Back' : 'Back to Home'}
          onClick={() => page.kind === 'list' && leaveList(page, page.backTo ?? 'Home')}><ArrowLeft aria-hidden size={20} /></button>}
        <h1 tabIndex={-1}>{listTitle(currentList)}</h1>
        {!syncPanel && <span className="preview-label">Test collection</span>}
        <button type="button" className="text-button" aria-label="Search"
          onClick={() => navigate({ kind: 'search', from: projectAreaRoute && page.kind === 'list' ? page : list(currentList) })}>
          <Search aria-hidden size={20} /></button>
        {mobileFilterPanel}
        {archiveActions(model)}
        {shortcutFilter && <div className="next-action-filters">
          <FilterChip label={shortcutFilter} onRemove={() => {
            header.current?.querySelector('h1')?.focus({ preventScroll: true });
            if (subset && page.kind === 'list') {
              updateListOptions(currentList, {});
              navigate({ ...page, subset: undefined });
            } else setUncoveredProjectsOnly(false);
          }} />
        </div>}
      </div> : (
        <div className="title-row desktop-list-title">
          <BrandHeading tabIndex={-1} />
          {!syncPanel && <span className="preview-label">Test collection</span>}
          <div className="desktop-list-tools">
            <button type="button" className="text-button search-trigger" data-home-list="search" onClick={() => navigate({ kind: 'search', from: list('Home') })}>
              <Search aria-hidden size={18} /> Search
            </button>
            {settingsButton}
          </div>
        </div>
      )}
    </header>
  );
}

export function DesktopHeader({ model, calendarEmptyToday }: { model: CollectionShell['lists']; calendarEmptyToday: boolean }) {
  const { currentList, header, projectAreaRoute, page, leaveList, navigate, subset, syncPanel,
    setFilterSlot, voice } = model;
  if (!currentList) return null;
  return (
    <header className="page-header desktop-list-header" ref={header}>
      {currentList !== 'Home' && (
        <div className="title-row desktop-list-back">
          <BackButton data-list-back
            onClick={() => page.kind === 'list' && (projectAreaRoute ? leaveList(page, 'Home') : navigate(list('Home')))}>
            {projectAreaRoute ? 'Back to project' : 'Back to Home'}
          </BackButton>
        </div>
      )}
      <div className="title-row desktop-list-title">
        <h1 tabIndex={-1}>{subset === 'overdue' ? 'Overdue next actions' : subset === 'follow-ups' ? 'Follow-ups today' : currentList === 'Home' ? 'Home' : listTitle(currentList)}</h1>
        {calendarEmptyToday && <p className="desktop-calendar-empty-status"><CalendarDays aria-hidden size="1em" /> No events today</p>}
        {!syncPanel && <span className="preview-label">Test collection</span>}
        <div className="desktop-list-tools">
          <span className="desktop-filter-slot" ref={setFilterSlot} />
          <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: page.kind === 'list' ? page : list(currentList) })}>
            <Search aria-hidden size={18} /> Search
          </button>
          <button type="button" className="primary desktop-new-item" {...voice.newItem(() => navigate({
            kind: 'editor', from: currentList, destination: captureStart(currentList), chooseDestination: true,
            returnTo: page.kind === 'list' ? page : undefined,
          }))}>
            New Item
          </button>
          {voice.control}
          {archiveActions(model)}
        </div>
      </div>
    </header>
  );
}
