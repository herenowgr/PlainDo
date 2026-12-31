// SPDX-License-Identifier: MIT
import type { MouseEvent } from 'react';
import { isDesktop } from '../../platform/windows.ts';

export function placeRowMenu(menu: HTMLDetailsElement, panel: HTMLElement, pointer?: { x: number; y: number }, focusFirst = true) {
  panel.removeAttribute('style');
  const anchor = menu.querySelector('summary')?.getBoundingClientRect();
  if (!anchor) return;
  const { width, height } = panel.getBoundingClientRect();
  const viewport = isDesktop ? null : window.visualViewport;
  const content = isDesktop ? null : menu.closest('.page-content')?.getBoundingClientRect();
  const topEdge = Math.max(viewport?.offsetTop ?? 0, content?.top ?? 0);
  const bottomEdge = Math.min(content?.bottom ?? window.innerHeight,
    viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
  const below = bottomEdge - anchor.bottom - 8;
  const above = anchor.top - topEdge - 8;
  const opensAbove = (!isDesktop && height <= above) || (height > below && above > below);
  const room = pointer ? window.innerHeight - 8 : Math.max(0, opensAbove ? above : below);
  const top = pointer?.y ?? (opensAbove ? anchor.top - Math.min(height, room) - 4 : anchor.bottom + 4);
  const left = pointer?.x ?? anchor.right - width;
  panel.style.inset = `${Math.max(topEdge + 4, Math.min(top, bottomEdge - Math.min(height, room) - 4))}px auto auto ${Math.max(4, Math.min(left, window.innerWidth - width - 4))}px`;
  panel.style.maxHeight = `${room}px`;
  if (focusFirst) panel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
}

/** Right-click, the Menu key or Shift+F10 on a row opens the menu of its three dots. Returns false when the row has none. */
export function openRowMenu(event: MouseEvent<HTMLElement>, closeOthers: () => void) {
  const target = event.target instanceof Element ? event.target : null;
  // Links and fields keep the system menu, with Copy link and Paste.
  if (!target || target.closest('a, input, textarea, select, .row-menu-content')) return;
  const row = target.closest<HTMLElement>('.record-row');
  const menu = row?.querySelector<HTMLDetailsElement>(':scope > .record-controls > .row-menu');
  const content = menu?.querySelector<HTMLElement>('.row-menu-content');
  if (!row || !menu || !content) return;
  event.preventDefault();
  closeOthers();
  menu.open = true;
  // The keyboard reports no pointer position, so the menu opens at the three dots.
  placeRowMenu(menu, content, event.button === 2 && event.clientX > 0 ? { x: event.clientX, y: event.clientY } : undefined);
  const opener = row.querySelector<HTMLElement>(':scope > .record-main .record-open');
  const closed = () => {
    // Opening also reports a toggle, after this function returns.
    if (menu.open) return;
    menu.removeEventListener('toggle', closed);
    content.removeAttribute('style');
    // Escape sends focus to the three dots. After a right-click it belongs to the row.
    if (document.activeElement === menu.querySelector('summary')) opener?.focus({ preventScroll: true });
  };
  menu.addEventListener('toggle', closed);
}
