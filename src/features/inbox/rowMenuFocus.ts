// SPDX-License-Identifier: MIT


export function closeRowMenus(target?: Node, restoreFocus = false) {
  let closed = false;
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('.row-menu[open]')) {
    if (target && menu.contains(target)) continue;
    menu.open = false;
    if (restoreFocus) menu.querySelector('summary')?.focus({ preventScroll: true });
    closed = true;
  }
  return closed;
}
