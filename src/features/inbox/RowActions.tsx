// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { Ellipsis } from 'lucide-react';
import { isDesktop } from '../../platform/windows.ts';
import { placeRowMenu } from '../desktop/rowMenu.ts';
import { closeRowMenus } from './rowMenuFocus.ts';

// @design-system FC-3221
export function RowActions({ title, label = `More actions for ${title}`, trigger, record, children }: {
  title?: string; label?: string; trigger?: Ref<HTMLElement>; record?: string; children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (isDesktop) return;
    const menu = details.current;
    return () => {
      if (!menu?.contains(document.activeElement)) return;
      const scope = menu.closest('.page-content');
      if (!scope) return;
      const summaries = [...scope.querySelectorAll<HTMLElement>('.record-row .record-action-menu > summary')]
        .filter(summary => summary.getClientRects().length > 0);
      const index = summaries.findIndex(summary => menu.contains(summary));
      if (index < 0) return;
      const next = summaries[index + 1] ?? summaries[index - 1];
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const target = next?.isConnected ? next
          : scope.querySelector<HTMLElement>('h1[tabindex]');
        target?.focus({ preventScroll: true });
      });
    };
  }, []);
  return <details ref={details} className="row-menu record-action-menu" onToggle={(event) => {
    const menu = event.currentTarget;
    if (!isDesktop) setExpanded(menu.open);
    const panel = menu.querySelector<HTMLElement>('.record-action-overlay');
    if (!panel) return;
    if (!menu.open) panel.removeAttribute('style');
    else if (!panel.style.inset) {
      closeRowMenus(menu);
      placeRowMenu(menu, panel, undefined, isDesktop || menu.querySelector('summary')?.matches(':focus-visible'));
    }
  }} onKeyDown={(event) => {
    const menu = event.currentTarget;
    if (isDesktop || !menu.open || event.defaultPrevented) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      menu.querySelector('summary')?.focus({ preventScroll: true });
      menu.open = false;
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    const items = [...menu.querySelectorAll<HTMLButtonElement>('.record-action-overlay button:not(:disabled)')];
    const index = items.findIndex(item => item === event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % items.length
      : event.key === 'ArrowUp' ? (index <= 0 ? items.length - 1 : index - 1) : -1;
    if (items[next]) {
      event.preventDefault();
      items[next].focus();
    }
  }}>
    <summary ref={trigger} data-menu-record={record} role={isDesktop ? undefined : 'button'} aria-expanded={isDesktop ? undefined : expanded} aria-label={label}
      onClick={(event) => {
        const menu = event.currentTarget.closest('details');
        if (!menu || menu.open) return;
        if (!isDesktop) event.currentTarget.focus({ preventScroll: true });
        closeRowMenus(menu);
        menu.querySelector('.record-action-overlay')?.removeAttribute('style');
      }}><Ellipsis aria-hidden size={20} /></summary>
    <div className="row-menu-content desktop-context-menu record-action-overlay" onClickCapture={(event) => {
      if (!isDesktop && event.target instanceof Element) {
        const item = event.target.closest<HTMLButtonElement>('button:not(:disabled)');
        item?.focus({ preventScroll: true });
      }
    }} onClick={(event) => {
      if (!isDesktop && event.target instanceof Element && event.target.closest('button:not(:disabled)')) {
        const menu = event.currentTarget.closest('details');
        if (menu?.open) {
          menu.open = false;
          menu.querySelector('summary')?.focus({ preventScroll: true });
        }
      }
    }}>{children}</div>
  </details>;
}
