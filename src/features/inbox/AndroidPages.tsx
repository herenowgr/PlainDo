// SPDX-License-Identifier: MIT
import { Plus } from 'lucide-react';
import { ReminderSettings } from '../settings/ReminderSettings.tsx';
import { ArrowLeft } from 'lucide-react';
import { ContextSettings } from '../settings/ContextSettings.tsx';
import { Help } from '../help/Help.tsx';
import { AndroidSettingsPage } from '../settings/AndroidSettingsPage.tsx';
import type { CollectionShell } from './useCollectionShell.ts';
import { AndroidHome } from './HomePage.tsx';
import { EditorHost } from './EditorHost.tsx';
import { ProjectPage } from './ProjectPage.tsx';
import { CapturePage } from './CapturePage.tsx';
import { AndroidMovePage, CalendarMovePage, CalendarDestination } from './MovePage.tsx';
import { ViewsPage, ContextResults } from './ViewsPage.tsx';
import { ListPageBody, ClosedRows, AndroidHeader } from './ListPage.tsx';
import { SettingsAndNotices, QueryPages, RecordDialogs, CalendarPage, PageFooter } from './CollectionPages.tsx';

export function AndroidPages({ model }: { model: CollectionShell }) {
  const { shell, content, projectCoverageMessage, currentList, error, page, androidBackupSettings, calendarSettings,
    checklists, navigate, weeklySettings, settingsImports, contextEntries, saveContext, contextActions, reminders,
    reminderError, calendarReminderError, taskReminderError, journal, settingsImported, storage, desktopContext,
    shownCalendar, voice } = model.workspace;
  const review = shownCalendar?.back?.kind === 'checklist' ? shownCalendar.back : undefined;
  const returnToReview = review ? () => navigate(review)
    : model.lists.fromReview && page.kind === 'list' ? () => model.lists.leaveList(page, 'Home') : undefined;
  const contextsOpen = page.kind === 'settings' && page.section === 'Contexts';
  const editing = page.kind === 'share' || page.kind === 'editor' || page.kind === 'views' && page.editing;
  return (
    <main className="shell workspace" ref={shell}>
      <div className="page-content" ref={content}>
        <p className="projects-coverage-announcement" role="status">{projectCoverageMessage}</p>
        {returnToReview && <div className="title-row review-return">
          <span>Weekly Review</span>
          <button type="button" className="text-button" onClick={returnToReview}>Back to review</button>
        </div>}
        {currentList && <AndroidHeader model={model.lists} />}
        {error && page.kind !== 'editor' && <p className="error" role="alert">{error}</p>}
        <SettingsAndNotices model={model.settings} />
        {page.kind === 'settings' && !contextsOpen && <AndroidSettingsPage
          androidBackupSettings={androidBackupSettings} calendarSettings={calendarSettings}
          openWeeklyReview={checklists ? () => navigate({ kind: 'weeklyReview', from: page.from }) : undefined}
          weeklySettings={weeklySettings} settingsImports={settingsImports}
          contextCount={contextEntries.length} openContexts={() => navigate({ ...page, section: 'Contexts' })}
          reminderSettings={reminders && <ReminderSettings syncProblem={reminderError || calendarReminderError || taskReminderError} />}
          telegram={journal.telegram} openTelegram={() => navigate({ kind: 'telegram', from: page.from })}
          settingsImported={settingsImported} openHelp={() => navigate({ kind: 'help', from: page.from })} />}
        {contextsOpen && <section className="query-screen">
          <button type="button" className="text-button" data-android-back onClick={() => navigate({ kind: 'settings', from: page.from })}>
            <ArrowLeft aria-hidden size={18} /> Settings
          </button>
          <ContextSettings entries={contextEntries} onChange={saveContext} {...contextActions} />
        </section>}
        {page.kind === 'help' && <Help storage={storage} onBack={() => navigate({ kind: 'settings', from: page.from })} />}
        <QueryPages model={model.queries} />
        {page.kind === 'views' && <ViewsPage model={model.views} />}
        {desktopContext && <ContextResults model={model.views} />}
        <RecordDialogs model={model.dialogs} />
        {(page.kind === 'capture' || page.kind === 'share') && <CapturePage model={model.capture} />}
        {shownCalendar && <CalendarPage model={model.calendarPage} />}
        {page.kind === 'chooseMove' && <AndroidMovePage model={model.move} />}
        {page.kind === 'moveToCalendar' && <CalendarMovePage model={model.move} />}
        {page.kind === 'chooseCalendarList' && <CalendarDestination model={model.move} />}
        {page.kind === 'editor' && <EditorHost model={model.editor} />}
        {page.kind === 'project' && <ProjectPage model={model.project} />}
        {currentList === 'Home' ? <AndroidHome model={model.home} /> : currentList && <ListPageBody model={model.lists} />}
        <ClosedRows model={model.lists} />
      </div>
      <PageFooter model={model.footer} actionsTarget={editing ? model.footer.setEditorFooter : undefined}>
        {currentList ? <>
          <button type="button" className="primary capture-button" {...voice.newItem(() => navigate({ kind: 'capture', from: currentList }))}>
            <Plus aria-hidden size={18} /> New Item
          </button>
          {voice.control}
        </> : page.kind === 'editor' && error && <p className="error editor-save-error" role="alert">{error}</p>}
      </PageFooter>
    </main>
  );
}
