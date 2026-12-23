// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { RemoveContextDialog } from '../settings/ContextActions.tsx';
import type { ContextActionsProps, ContextEntry } from '../settings/ContextActions.tsx';

type Target = { entry: ContextEntry; trigger: HTMLElement; x: number; y: number };

/** The right-click menu of the sidebar's contexts. The Menu key and Shift+F10 open it on the focused context. */
export function useContextMenu({ onAdd, onRemove, onManage, fallbackFocus }: ContextActionsProps & {
  onManage: () => void;
  fallbackFocus: () => void;
}) {
  const [target, setTarget] = useState<Target>();
  const [removing, setRemoving] = useState<Target>();
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');

  function open(event: MouseEvent<HTMLElement>, entry: ContextEntry) {
    event.preventDefault();
    const trigger = event.currentTarget;
    const row = trigger.getBoundingClientRect();
    // The keyboard reports no pointer position, so the menu starts under the row.
    const pointer = event.button === 2 && event.clientX > 0;
    setProblem('');
    setTarget({ entry, trigger, x: pointer ? event.clientX : row.left + 24, y: pointer ? event.clientY : row.bottom });
  }

  async function add({ name }: ContextEntry) {
    try {
      await onAdd(name);
      setStatus(`@${name} added to reusable contexts.`);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'Could not save this context. Try again.');
    }
  }

  const items = target && [
    target.entry.reusable
      ? { label: 'Remove from reusable contexts', run: () => setRemoving(target) }
      : { label: 'Add to reusable contexts', run: () => void add(target.entry) },
    { label: 'Manage contexts', run: onManage },
  ];
  return { open, menu: <>
    {target && items && <Menu key={`${target.entry.name} ${target.x} ${target.y}`} target={target} items={items} onClose={() => setTarget(undefined)} />}
    {removing && <RemoveContextDialog entry={removing.entry} onRemove={onRemove} onClose={() => setRemoving(undefined)}
      onRemoved={() => {
        setStatus(`@${removing.entry.name} removed from reusable contexts.`);
        // An unused context leaves the sidebar after removal, so its row can no longer receive focus.
        requestAnimationFrame(() => { if (!removing.trigger.isConnected) fallbackFocus(); });
      }} />}
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="desktop-context-status" role="status">{status}</div>
  </> };
}

function Menu({ target, items, onClose }: { target: Target; items: { label: string; run: () => void }[]; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: target.x, top: target.y });
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    element.showPopover();
    const { width, height } = element.getBoundingClientRect();
    setPlace({ left: Math.max(4, Math.min(target.x, window.innerWidth - width - 4)), top: Math.max(4, Math.min(target.y, window.innerHeight - height - 4)) });
    element.querySelector('button')?.focus({ preventScroll: true });
  }, [target]);
  useEffect(() => {
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  });

  function close() {
    target.trigger.focus({ preventScroll: true });
    onClose();
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    buttons.at(next % buttons.length)?.focus();
  }
  // The browser closes the menu when the user clicks elsewhere or the window loses it to another popover.
  return <div ref={menu} popover="auto" role="menu" aria-label={`@${target.entry.name}`} className="desktop-context-menu" style={place}
    onKeyDown={keyDown} onContextMenu={(event) => event.preventDefault()}
    onToggle={(event) => { if (event.newState === 'closed') onClose(); }}>
    {items.map(({ label, run }) => <button key={label} type="button" role="menuitem" tabIndex={-1}
      onClick={() => { close(); run(); }}>{label}</button>)}
  </div>;
}
