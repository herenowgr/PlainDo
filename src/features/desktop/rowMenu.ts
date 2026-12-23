// SPDX-License-Identifier: MIT
import type { MouseEvent } from 'react';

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
  if (event.button === 2 && event.clientX > 0) {
    const { width, height } = content.getBoundingClientRect();
    content.style.position = 'fixed';
    content.style.inset = `${Math.max(4, Math.min(event.clientY, window.innerHeight - height - 4))}px auto auto ${
      Math.max(4, Math.min(event.clientX, window.innerWidth - width - 4))}px`;
  }
  const opener = row.querySelector<HTMLElement>(':scope > .record-main .record-open');
  content.querySelector('button')?.focus({ preventScroll: true });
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
