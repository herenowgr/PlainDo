// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../../core/models/document.ts';
import type { JournalDocument } from '../../repository/localJournal.ts';
import { isDesktop } from '../../platform/windows.ts';
import { list, browseKey } from './page.ts';
import type { ListPage, QueryPage, ListScreen, Page } from './page.ts';
import { closeRowMenus } from './rowMenuFocus.ts';
import type { RefObject } from 'react';

export function useCollectionBack(page: Page, onBack: () => boolean) {
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Node)) return;
      const menu = document.querySelector('.record-action-menu[open]');
      if (!isDesktop && menu && !menu.contains(event.target)) {
        closeRowMenus(undefined, true);
        event.preventDefault();
        event.stopPropagation();
      } else closeRowMenus(event.target);
    };
    const dismissFloatingRowMenu = (event: Event) => {
      const menu = document.querySelector<HTMLDetailsElement>('.record-action-menu[open]');
      if (!menu || event.target instanceof Node && menu.contains(event.target)) return;
      const returnFocus = menu.contains(document.activeElement);
      menu.open = false;
      if (returnFocus) menu.querySelector('summary')?.focus({ preventScroll: true });
    };
    // Escape does what Android Back does: close the open dialog or menu,
    // or use the screen's own back control (for example Cancel in the event editor).
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
      if (dialog) {
        if (dialog.querySelector('.row-menu[open]') && closeRowMenus(undefined, true)) {
          event.preventDefault();
          return;
        }
        const cancel = [...dialog.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
          .find((button) => button.closest('dialog') === dialog && !button.disabled);
        if (cancel) { event.preventDefault(); cancel.click(); }
        return;
      }
      if (closeRowMenus(undefined, true)) { event.preventDefault(); return; }
      if (isDesktop && document.querySelector(':popover-open')) return;
      const visible = (button: HTMLButtonElement) =>
        !button.closest('dialog, [inert]') && !button.disabled && button.offsetParent !== null;
      let back = [...document.querySelectorAll<HTMLButtonElement>('[data-android-back]')].find(visible);
      if (!back && isDesktop) {
        if (event.target instanceof HTMLElement &&
            (event.target.isContentEditable || event.target.matches('input, textarea, select'))) return;
        back = [...document.querySelectorAll<HTMLButtonElement>('[data-list-back]')].find(visible);
      }
      if (back) { event.preventDefault(); back.click(); }
    };
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    window.visualViewport?.addEventListener('resize', dismissFloatingRowMenu);
    window.visualViewport?.addEventListener('scroll', dismissFloatingRowMenu);
    window.addEventListener('scroll', dismissFloatingRowMenu, true);
    window.addEventListener('resize', dismissFloatingRowMenu);
    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
      window.visualViewport?.removeEventListener('resize', dismissFloatingRowMenu);
      window.visualViewport?.removeEventListener('scroll', dismissFloatingRowMenu);
      window.removeEventListener('scroll', dismissFloatingRowMenu, true);
      window.removeEventListener('resize', dismissFloatingRowMenu);
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    window.plainDoBack = onBack;
    return () => { delete window.plainDoBack; };
  }, [page]);
}

export function handleBack(page: Page, {
  saving, changingReview, shell, projectOrigin, desktopHelpOrigin, navigate, leaveList, closeSettings, closeMoveChooser,
}: {
  saving: RefObject<boolean>;
  changingReview: RefObject<boolean>;
  shell: RefObject<HTMLElement | null>;
  projectOrigin: RefObject<QueryPage | ListScreen | null>;
  desktopHelpOrigin: RefObject<Page>;
  navigate: (next: Page) => void;
  leaveList: (page: ListScreen, fallback: ListPage) => void;
  closeSettings: (page: Extract<Page, { kind: 'settings' }>) => void;
  closeMoveChooser: (page: Extract<Page, { kind: 'chooseMove' }>) => void;
}) {
  const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
  if (dialog) {
    if (dialog.querySelector('.row-menu[open]') && closeRowMenus(undefined, true)) return true;
    const cancel = [...dialog.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
      .find((button) => button.closest('dialog') === dialog);
    if (cancel) cancel.click();
    else if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    return true;
  }
  if (closeRowMenus(undefined, true)) return true;
  if (saving.current || changingReview.current) return true;
  switch (page.kind) {
    case 'list':
      if (page.name === 'Home') return false;
      leaveList(page, page.backTo ?? 'Home'); break;
    case 'checklists':
      navigate(page.back ?? list('Home')); break;
    case 'checklist':
      navigate(page.back); break;
    case 'calendarShortcut':
      navigate(page.back ?? list('Home')); break;
    case 'project':
      navigate(projectOrigin.current ?? list('projects.txt')); break;
    case 'context':
      navigate(list('Home')); break;
    case 'search': case 'closedRecord':
      navigate(page.from); break;
    case 'share': case 'capture': case 'editor': case 'moveToCalendar':
      shell.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click(); break;
    case 'settings':
      closeSettings(page); break;
    case 'telegram':
      // During setup the last one is Cancel. Otherwise it returns to Settings.
      [...shell.current?.querySelectorAll<HTMLButtonElement>('[data-android-back]') ?? []].at(-1)?.click(); break;
    case 'weeklyReview':
      navigate({ kind: 'settings', from: page.from }); break;
    case 'help':
      navigate(isDesktop ? desktopHelpOrigin.current : { kind: 'settings', from: page.from }); break;
    case 'chooseCalendarList':
      navigate(page.returnTo ?? list('Home')); break;
    case 'views':
      if (page.editing) shell.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click();
      else navigate(page.origin ?? (page.id ? { kind: 'views' } : list('Home')));
      break;
    case 'chooseMove':
      closeMoveChooser(page); break;
  }
  return true;
}

export function useCollectionFocus(page: Page, currentList: ListPage | null, areaFocusKey: string | undefined,
  journal: JournalDocument, content: RefObject<HTMLDivElement | null>) {
  const listPosition = useRef<{ key: string; top: number; trigger: HTMLElement | null }>(undefined);
  const editorFocusReturn = useRef<{ trigger?: HTMLElement; key?: string; calendarKey?: string }>(undefined);
  const completionFocus = useRef<{
    trigger: HTMLButtonElement;
    collection: Collection;
    list: Element;
    next: string[];
  }>(undefined);
  const header = useRef<HTMLElement>(null);
  const shell = useRef<HTMLElement>(null);
  const homeOrigin = useRef<{ list: ListPage | 'checklists' | 'weekly-review' | 'views' | 'search'; scrollTop: number } | null>(null);
  const wasHome = useRef(true);
  const settingsOrigin = useRef<number | null>(null);
  const queryReturn = useRef<{ page: QueryPage; key: string; top: number } | null>(null);
  const projectOrigin = useRef<QueryPage | ListScreen | null>(null);

  useLayoutEffect(() => {
    const workspace = shell.current;
    const viewport = window.visualViewport;
    if (!workspace || !viewport) return;

    const fitVisibleHeight = () => {
      if (viewport.scale === 1 && viewport.height < window.innerHeight) {
        workspace.style.setProperty('--workspace-height', `${viewport.height}px`);
      } else {
        workspace.style.removeProperty('--workspace-height');
      }
    };

    fitVisibleHeight();
    viewport.addEventListener('resize', fitVisibleHeight);
    return () => viewport.removeEventListener('resize', fitVisibleHeight);
  }, []);

  useLayoutEffect(() => {
    if (isDesktop && page.kind === 'editor' && page.fromProject !== undefined) return;
    content.current?.scrollTo(0, 0);
    if (queryReturn.current?.page === page) {
      const { key, top } = queryReturn.current;
      queryReturn.current = null;
      content.current?.scrollTo(0, top);
      const result = shell.current?.querySelector<HTMLElement>(`[data-query-record="${CSS.escape(key)}"]`);
      if (result) {
        result.focus({ preventScroll: true });
        return;
      }
    }
    if ((page.kind === 'views' && !page.editing) || page.kind === 'closedRecord' || page.kind === 'context') {
      shell.current?.querySelector<HTMLElement>('.query-screen h1')?.focus();
    }
    if (page.kind === 'settings') {
      const heading = page.section === 'Contexts' ? '#context-settings-heading'
        : page.section && isDesktop ? '.desktop-settings-detail h2' : '#settings-heading';
      shell.current?.querySelector<HTMLElement>(heading)?.focus({ preventScroll: true });
    }
    if (page.kind === 'weeklyReview') shell.current?.querySelector<HTMLElement>('#weekly-review-heading')?.focus();
    if (page.kind === 'telegram') shell.current?.querySelector<HTMLElement>('#telegram-page-heading')?.focus();
    if (page.kind === 'help') shell.current?.querySelector<HTMLElement>('#help-heading')?.focus();
    if (page.kind === 'project') shell.current?.querySelector<HTMLElement>('.project-header h1')?.focus();
    if (page.kind === 'chooseMove') shell.current?.querySelector<HTMLElement>('#move-destination-heading')?.focus();
  }, [page]);

  useLayoutEffect(() => {
    if (!currentList) return;
    if (settingsOrigin.current !== null) {
      content.current?.scrollTo(0, settingsOrigin.current);
      settingsOrigin.current = null;
      header.current?.querySelector<HTMLButtonElement>('[data-open-settings]')?.focus({ preventScroll: true });
      return;
    }
    const areaHeading = areaFocusKey ? shell.current?.querySelector<HTMLElement>('[data-horizons-focus-heading]') : undefined;
    const heading = areaHeading ?? header.current?.querySelector('h1');
    if (currentList === 'Home') {
      if (wasHome.current && !homeOrigin.current) return;
      wasHome.current = true;
      const origin = homeOrigin.current;
      homeOrigin.current = null;
      const entry = origin && document.querySelector<HTMLButtonElement>(`[data-home-list="${CSS.escape(origin.list)}"]`);
      if (origin && entry && !entry.disabled) {
        content.current?.scrollTo(0, origin.scrollTop);
        entry.focus({ preventScroll: true });
        entry.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else {
        heading?.focus();
      }
    } else {
      wasHome.current = false;
      heading?.focus();
    }
  }, [currentList, areaFocusKey]);

  // The pane can close without changing currentList. Restore the record after route-level focus handling.
  useLayoutEffect(() => {
    const savedPosition = listPosition.current;
    if (savedPosition && savedPosition.key === browseKey(page)) {
      listPosition.current = undefined;
      content.current?.scrollTo(0, savedPosition.top);
      if (savedPosition.trigger?.isConnected) savedPosition.trigger.focus({ preventScroll: true });
    }
    const origin = editorFocusReturn.current;
    if (!origin) return;
    editorFocusReturn.current = undefined;
    const menuKey = !isDesktop && origin.trigger?.tagName === 'SUMMARY' && origin.key;
    const trigger = origin.trigger?.isConnected ? origin.trigger
      : menuKey ? shell.current?.querySelector<HTMLElement>(
        `.record-action-menu > summary[data-menu-record="${CSS.escape(menuKey)}"]`,
      )
      : origin.calendarKey ? document.querySelector<HTMLElement>(`[data-calendar-drag-source="${CSS.escape(origin.calendarKey)}"]`)
      : origin.key ? shell.current?.querySelector<HTMLButtonElement>(
        `[data-desktop-record="${CSS.escape(origin.key)}"], [data-android-record="${CSS.escape(origin.key)}"], [data-query-record="${CSS.escape(origin.key)}"]`,
      ) : null;
    if (trigger) trigger.focus({ preventScroll: isDesktop || !!menuKey });
    else if (document.activeElement === document.body) header.current?.querySelector('h1')?.focus();
  }, [page]);

  useLayoutEffect(() => {
    const pending = completionFocus.current;
    if (!pending || collectionFiles.some((file) => journal.snapshot.collection[file] !== pending.collection[file])) return;
    completionFocus.current = undefined;
    if (document.activeElement !== document.body && document.activeElement !== pending.trigger) return;
    const buttons = pending.list.isConnected
      ? [...pending.list.querySelectorAll<HTMLButtonElement>('.completion-button:not(:disabled)')]
        .filter((button) => button.closest('ul.records') === pending.list) : [];
    const byKey = new Map(buttons.map((button) => [button.dataset.completionRecord, button]));
    const next = pending.next.map((key) => byKey.get(key)).find(Boolean);
    (next ?? header.current?.querySelector('h1') ?? shell.current?.querySelector('h1'))?.focus();
  }, [journal.revision, page]);

  return { shell, header, homeOrigin, settingsOrigin, queryReturn, projectOrigin, listPosition, editorFocusReturn, completionFocus };
}
