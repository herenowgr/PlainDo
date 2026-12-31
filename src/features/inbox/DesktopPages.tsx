// SPDX-License-Identifier: MIT
import { CalendarDays, ClipboardCheck, House, Settings, Zap } from 'lucide-react';
import { calendarMoveListDestinations } from '../../application/calendarTransfers.ts';
import { leaveDesktopEvent, leaveForm } from '../../application/unsavedChanges.ts';
import { isTauri } from '@tauri-apps/api/core';
import { desktopAdapter } from '../../platform/windows.ts';
import { DesktopImport } from '../desktop/DesktopImport.tsx';
import { DesktopFrameWithCalendar } from '../desktop/DesktopToday.tsx';
import { openRowMenu } from '../desktop/rowMenu.ts';
import { DesktopHelp } from '../desktop/DesktopHelp.tsx';
import { list } from './page.ts';
import { closeRowMenus } from './rowMenuFocus.ts';
import { listTitle, listIcons } from './listLabels.ts';
import type { CollectionShell } from './useCollectionShell.ts';
import { DesktopHome } from './HomePage.tsx';
import { EditorHost } from './EditorHost.tsx';
import { ProjectPage } from './ProjectPage.tsx';
import { CapturePage } from './CapturePage.tsx';
import { DesktopMovePage, CalendarMovePage, CalendarDestination } from './MovePage.tsx';
import { DesktopViewForm, ViewsPage, ContextResults } from './ViewsPage.tsx';
import { DesktopList, ClosedRows, DesktopHeader } from './ListPage.tsx';
import { SettingsAndNotices, ChecklistPage, QueryPages, RecordDialogs, CalendarPage, PageFooter, recordUndoNotice } from './CollectionPages.tsx';

function DesktopWorkspace({ model, calendarEmptyToday }: { model: CollectionShell; calendarEmptyToday: boolean }) {
  const { shell, desktopEditor, startRecordDrag, trackRecordDrag, endRecordDrag, preventDragClick, desktopSettingsOpen,
    content, projectCoverageMessage, currentList, error, page, stepReview, desktopReview,
    setDesktopReviewCollapsed, narrowDesktop, navigate, storage, desktopHelpOrigin, desktopContext, shownCalendar, shownProject,
    attachments, importDesktopFiles } = model.workspace;
  const eventDropList = page.kind === 'list' && !desktopEditor
    ? calendarMoveListDestinations.find(file => file === (page.name === 'Next Actions' ? 'todo.txt' : page.name))
    : undefined;
  return (
    <main data-event-drop-list={eventDropList} className="shell workspace" ref={shell} inert={desktopEditor || undefined}
      onContextMenu={(event) => openRowMenu(event, closeRowMenus)}
      onPointerDown={startRecordDrag} onPointerMove={trackRecordDrag}
      onPointerUp={(event) => endRecordDrag(event, true)}
      onPointerCancel={(event) => endRecordDrag(event)}
      onLostPointerCapture={(event) => endRecordDrag(event)}
      onClickCapture={preventDragClick}>
      <div className={desktopSettingsOpen ? 'page-content desktop-settings-section' : 'page-content'} ref={content}>
        <p className="projects-coverage-announcement" role="status">{projectCoverageMessage}</p>
        {currentList && <DesktopHeader model={model.lists} calendarEmptyToday={calendarEmptyToday} />}
        {error && page.kind !== 'editor' && <p className="error" role="alert">{error}</p>}
        {stepReview && !desktopReview && !desktopEditor && <button type="button" className="text-button"
          onClick={() => leaveDesktopEvent(() => {
            setDesktopReviewCollapsed(false);
            if (narrowDesktop) navigate(stepReview);
          })}><ClipboardCheck aria-hidden size="1em" /> Back to Weekly Review</button>}
        <SettingsAndNotices model={model.settings} />
        {page.kind === 'help' && <DesktopHelp storage={storage} onBack={() => navigate(desktopHelpOrigin.current)}
          backLabel={desktopHelpOrigin.current.kind === 'list' && desktopHelpOrigin.current.name === 'Home' ? 'Back to Home' : 'Back'} />}
        <QueryPages model={model.queries} />
        {page.kind === 'views' && (page.editing ? <DesktopViewForm model={model.views} /> : <ViewsPage model={model.views} />)}
        {desktopContext && <ContextResults model={model.views} />}
        <RecordDialogs model={model.dialogs} />
        {(page.kind === 'capture' || page.kind === 'share') && <CapturePage model={model.capture} />}
        {shownCalendar && <CalendarPage model={model.calendarPage} />}
        {page.kind === 'chooseMove' && <DesktopMovePage model={model.move} />}
        {page.kind === 'moveToCalendar' && <CalendarMovePage model={model.move} />}
        {page.kind === 'chooseCalendarList' && <CalendarDestination model={model.move} />}
        {shownProject && <ProjectPage model={{ ...model.project, page: shownProject }} />}
        {currentList === 'Home' ? <DesktopHome model={model.home} /> : currentList && <DesktopList model={model.lists} />}
        <ClosedRows model={model.lists} />
        {currentList === 'inbox.txt' && desktopAdapter?.importFiles && isTauri() && attachments &&
          <div className="desktop-import-row"><DesktopImport onImport={importDesktopFiles} /></div>}
      </div>
      <PageFooter model={model.footer} showUndo={false} />
    </main>
  );
}

export function DesktopPages({ model }: { model: CollectionShell }) {
  const { narrowDesktop, today, currentList, navigate, page, openHomeList, shownCalendar, checklists, contextEntries,
    desktopContext, actions, contextActions, openDesktopSettings, lockNow, openDesktopHelp, viewsOrigin,
    desktopSettingsOpen, projectCalendarPane, projectCalendarPaneOpen, nextActionsCalendarPaneOpen,
    calendarPaneOpen, subset, shownProject, setProjectCalendarPaneOpen, setNextActionsCalendarPaneOpen, setCalendarPaneOpen,
    canMoveToCalendar, desktopReview, setReviewFooter, desktopEditor, setEditorFooter, error, calendarWorkspace } = model.workspace;
  return (
    <DesktopFrameWithCalendar narrow={narrowDesktop} today={today}
      undoNotice={recordUndoNotice(model.footer, true)}
      lists={[
        { label: 'Home', icon: House, current: currentList === 'Home', open: () => leaveForm(() => navigate(list('Home'))) },
        ...(['inbox.txt', 'Next Actions', 'projects.txt'] as const).map((destination) => ({ label: listTitle(destination),
          icon: destination === 'Next Actions' ? Zap : listIcons[destination],
          current: currentList === destination || destination === 'projects.txt' && !!shownProject,
          open: () => leaveForm(() => openHomeList(destination)),
          ...(destination === 'Next Actions' ? { eventDropList: 'todo.txt' as const } : { dropList: destination }) })),
        { label: 'Calendars', icon: CalendarDays, current: !!shownCalendar, open: () => {
          if (page.kind !== 'calendarShortcut') leaveForm(() => navigate({ kind: 'calendarShortcut', back: page }));
        } },
      ]}
      listGroup={[
        ...(['todo.txt', 'waitingfor.txt', 'somedaymaybe.txt', 'ticklers.txt', 'reference.txt', 'horizons.txt', 'done.txt'] as const).map((destination) => ({
          label: listTitle(destination), icon: listIcons[destination], current: currentList === destination, open: () => leaveForm(() => openHomeList(destination)), dropList: destination === 'done.txt' ? undefined : destination,
        })),
        ...(checklists ? [{ label: 'Checklists', icon: ClipboardCheck,
          current: page.kind === 'checklists', open: () => leaveForm(() => navigate({ kind: 'checklists' })) }] : []),
      ]}
      contexts={contextEntries.map((context) => ({ label: `@${context.name}`, context,
        current: desktopContext?.name === context.name,
        count: actions.next.filter(({ record }) => record.contexts.includes(context.name)).length,
        open: () => leaveForm(() => navigate({ kind: 'context', name: context.name })),
      }))}
      contextActions={{ ...contextActions, onManage: () => leaveForm(() => openDesktopSettings('Contexts')) }}
      lock={lockNow}
      settings={{ label: 'Settings', icon: Settings, current: page.kind === 'settings', open: () => {
        if (page.kind !== 'settings') leaveForm(openDesktopSettings);
      } }}
      help={{ current: page.kind === 'help', open: () => leaveForm(() => openDesktopHelp(currentList ?? 'Home')) }}
      views={{ active: page.kind === 'views', toggle: () => {
        if (page.kind === 'views') navigate(viewsOrigin.current);
        else leaveForm(() => {
          viewsOrigin.current = page;
          navigate({ kind: 'views' });
        });
      } }}
      calendar={desktopSettingsOpen ? undefined : {
        workspace: calendarWorkspace,
        open: shownCalendar ? false : projectCalendarPane ? projectCalendarPaneOpen
          : currentList === 'Next Actions' ? nextActionsCalendarPaneOpen : calendarPaneOpen,
        mainOpen: !!shownCalendar,
        nextActions: page.kind === 'list' && page.name === 'Next Actions' && !subset,
        toggle: (open) => {
          if (projectCalendarPane) setProjectCalendarPaneOpen(open);
          else if (currentList === 'Next Actions') setNextActionsCalendarPaneOpen(open);
          else setCalendarPaneOpen(open);
        },
        toggleMain: () => leaveForm(() => navigate(shownCalendar ? shownCalendar.back ?? list('Home') : { kind: 'calendarShortcut', back: page })),
        acceptsTask: canMoveToCalendar,
        onOpenDay: (date, connectOnOpen) => {
          if (page.kind !== 'calendarShortcut') leaveForm(() => navigate({ kind: 'calendarShortcut', back: page, connectOnOpen, range: { mode: 'day', date } }));
        },
      }}
      review={!desktopSettingsOpen && desktopReview && <><ChecklistPage model={model.queries} /><footer className="desktop-review-actions" ref={setReviewFooter} /></>}
      editor={desktopEditor && <>
        <div className="desktop-editor-content"><EditorHost model={model.editor} /></div>
        <footer className="desktop-editor-actions">
          {error && <p className="error editor-save-error" role="alert">{error}</p>}
          <div ref={setEditorFooter} />
        </footer>
      </>}>
      {(calendarEmptyToday) => <DesktopWorkspace model={model} calendarEmptyToday={calendarEmptyToday} />}
    </DesktopFrameWithCalendar>
  );
}
