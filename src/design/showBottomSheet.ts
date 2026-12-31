// SPDX-License-Identifier: MIT
import { isDesktop } from '../platform/windows.ts';

export function showBottomSheet(dialog: HTMLDialogElement | null) {
  if (!dialog || dialog.open) return;
  dialog.showModal();
  if (isDesktop) return;

  const controller = new AbortController();
  const { signal } = controller;
  let start: Touch | undefined;
  let distance = 0;
  const reset = () => {
    start = undefined;
    distance = 0;
    dialog.style.removeProperty('translate');
  };
  dialog.addEventListener('touchstart', (event) => {
    reset();
    const target = event.target;
    if (event.touches.length !== 1 || !(target instanceof Element) || target.closest('input, textarea, select')) return;
    // A drag that starts inside a scrolled list belongs to that list until the finger lifts.
    const list = target.closest('[data-sheet-scroll]');
    if (!list || list.scrollTop <= 0) start = event.touches[0];
  }, { signal, passive: true });
  dialog.addEventListener('touchmove', (event) => {
    if (!start) return;
    if (event.touches.length !== 1 || !event.cancelable) return reset();
    const touch = event.touches[0];
    const dy = touch.clientY - start.clientY;
    if (!distance && dy <= Math.abs(touch.clientX - start.clientX)) return reset();
    event.preventDefault();
    distance = Math.max(0, dy);
    dialog.style.translate = `0 ${distance}px`;
  }, { signal, passive: false });
  dialog.addEventListener('touchend', (event) => {
    if (distance && event.cancelable) event.preventDefault();
    if (distance >= 64) dialog.close();
    reset();
  }, { signal });
  dialog.addEventListener('touchcancel', reset, { signal });
  dialog.addEventListener('close', () => {
    controller.abort();
    reset();
  }, { once: true });
}
