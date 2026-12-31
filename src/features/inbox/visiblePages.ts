// SPDX-License-Identifier: MIT
import { isDesktop } from '../../platform/windows.ts';
import { selectOpenProject } from '../../application/recordScreenData.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { ListPage, Page, ReviewPage } from './page.ts';

// Desktop keeps the originating screen behind an editor or a review pane.
export function visiblePages(page: Page, settingsOriginPage: Page,
  reviewReturn: { name: ListPage; page: ReviewPage } | undefined, narrowDesktop: boolean, desktopReviewCollapsed: boolean,
  records: readonly LocatedRecord[]) {
  const desktopEditor = isDesktop && page.kind === 'editor';
  const editorOrigin = desktopEditor && page.fromProject === undefined ? page.returnTo : undefined;
  const shownProject = page.kind === 'project' ? page
    : desktopEditor && page.fromProject !== undefined
      ? { kind: 'project' as const, raw: selectOpenProject(records, page.fromProject, true)?.raw ?? page.fromProject }
      : undefined;
  const shownSearch = page.kind === 'search' ? page : editorOrigin?.kind === 'search' ? editorOrigin : undefined;
  const shownCalendar = page.kind === 'calendarShortcut' ? page : editorOrigin?.kind === 'calendarShortcut' ? editorOrigin : undefined;
  const desktopMove = isDesktop && page.kind === 'chooseMove';
  const projectCalendarPane = page.kind === 'project'
    || ((page.kind === 'editor' || page.kind === 'chooseMove') && page.fromProject !== undefined);
  const desktopSettingsOpen = isDesktop && page.kind === 'settings';
  const desktopSetting = desktopSettingsOpen ? page.section ?? 'Storage' : undefined;
  const settingsBackLabel = desktopSettingsOpen &&
    settingsOriginPage.kind === 'list' && settingsOriginPage.name === 'Home' ? 'Back to Home' : 'Back';
  const desktopViewOrigin = isDesktop && page.kind === 'views' && page.editing ? page.origin : undefined;
  const desktopContext = page.kind === 'context' ? page
    : desktopViewOrigin?.kind === 'context' ? desktopViewOrigin
    : editorOrigin?.kind === 'context' ? editorOrigin
    : desktopMove && page.returnTo?.kind === 'context' ? page.returnTo : undefined;
  const structuredReview = page.kind === 'checklist' && page.session ? { ...page, session: page.session } : undefined;
  const returningReview = page.kind === 'editor' && page.returnTo?.kind === 'checklist' && page.returnTo.session
    ? { ...page.returnTo, session: page.returnTo.session } : undefined;
  const calendarBack = shownCalendar?.back;
  const calendarReview = calendarBack?.kind === 'checklist' && calendarBack.session
    ? { ...calendarBack, session: calendarBack.session } : undefined;
  const stepList = page.kind === 'list' ? page.name : desktopEditor ? page.from : calendarBack?.kind === 'list' ? calendarBack.name : undefined;
  const listReview = stepList === reviewReturn?.name ? reviewReturn?.page : undefined;
  const stepReview = calendarReview ?? (page.kind === 'checklists' ? page.back : undefined) ?? listReview;
  const desktopReview = isDesktop && !narrowDesktop && !desktopReviewCollapsed
    ? structuredReview ?? returningReview ?? stepReview : undefined;
  const reviewOrigin = desktopReview && structuredReview ? structuredReview.back : undefined;
  const shownChecklists = page.kind === 'checklists' ? page : reviewOrigin?.kind === 'checklists' ? reviewOrigin : undefined;
  const currentList = page.kind === 'list' ? page.name
    : desktopViewOrigin?.kind === 'list' ? desktopViewOrigin.name
    : (desktopEditor && !shownSearch && !shownCalendar && !shownProject || desktopMove) && !desktopContext ? page.from
    : reviewOrigin?.kind === 'list' ? reviewOrigin.name : null;
  const subset = page.kind === 'list' ? page.subset : editorOrigin?.kind === 'list' ? editorOrigin.subset : undefined;
  return {
    desktopEditor, shownSearch, shownCalendar, shownProject, projectCalendarPane, desktopSettingsOpen, desktopSetting,
    settingsBackLabel, desktopContext, structuredReview, stepReview, desktopReview, shownChecklists, currentList, subset,
  };
}
