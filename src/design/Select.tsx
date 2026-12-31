// SPDX-License-Identifier: MIT
import { Check, ChevronDown, Circle, CircleDot } from 'lucide-react';
import { Children, isValidElement, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { foldSearchText } from '@plaindo/gtdtxt-core/rules/searchText';
import { isDesktop } from '../platform/windows.ts';
import { SettingsRow } from './SettingsRow.tsx';
import { showBottomSheet } from './showBottomSheet.ts';
import './select.css';

type OptionProps = { value?: string | number; children: ReactNode; disabled?: boolean };
type GroupProps = { label: string; children: ReactNode };

// @design-system FC-50038
// @design-system FC-50042
export function Select({ label, value, rowValue, inline, disabled, busy, searchable, checkedOptions, renderOption, children, onChange }: {
  label: string;
  value?: string;
  rowValue?: string;
  inline?: boolean;
  disabled?: boolean;
  busy?: boolean;
  searchable?: boolean;
  checkedOptions?: ReadonlyMap<string, boolean>;
  renderOption?: (value: string, label: string) => ReactNode;
  children: ReactNode;
  onChange: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Memoized so a long, memoized option list (time zones) is not re-read on every render.
  const options = useMemo(() => selectOptions(children), [children]);
  const available = options.filter((option) => !option.disabled);
  const current = value === undefined ? undefined : options.find((option) => option.value === value) ?? available[0];
  const selectedLabels = checkedOptions && options.filter((option) => checkedOptions.get(option.value)).map((option) => option.label);
  const selection = selectedLabels?.length ? selectedLabels.join(', ') : current?.label;
  if (inline) rowValue = selection ?? '';
  const triggerValue = rowValue !== undefined && current?.value ? rowValue : selection;
  const visible = query.trim()
    ? options.filter((option) => foldSearchText(option.label).includes(foldSearchText(query.trim())))
    : options;

  function moveOptionFocus(event: KeyboardEvent<HTMLUListElement>) {
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!direction) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const focused = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (focused === -1) return;
    event.preventDefault();
    buttons[(focused + direction + buttons.length) % buttons.length]?.focus();
  }

  if (isDesktop && value !== undefined && !searchable && !checkedOptions) {
    const control = <select className="desktop-native-select" aria-label={label} aria-busy={busy} value={value}
      disabled={disabled || busy || !available.length} onChange={(event) => onChange(event.currentTarget.value)}>
      {children}
    </select>;
    return rowValue === undefined ? control : <label className="desktop-setting-row">
      <span>{label}</span>
      {control}
    </label>;
  }

  return <>
    <button className={rowValue === undefined ? 'select-trigger' : 'list-link settings-row-trigger'} type="button"
      aria-haspopup="dialog" aria-expanded={open} aria-busy={busy}
      aria-label={triggerValue ? `${label}: ${triggerValue}` : label}
      disabled={disabled || available.length === 0 || available.length === 1 && available[0].value === value}
      onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        // The option list is only rendered while the picker is open (a time zone picker has
        // over 400 options), so mount it before showModal() moves focus into the dialog.
        flushSync(() => { setQuery(''); setOpen(true); });
        showBottomSheet(dialog.current);
      }}>
      {rowValue === undefined ? <><span>{selection ?? label}</span><ChevronDown aria-hidden size={16} /></>
        : <SettingsRow label={label} value={rowValue} />}
    </button>
    {createPortal(
      <dialog className="select-dialog" ref={dialog} aria-labelledby={heading} onClose={() => setOpen(false)}>
        {open && <div className="select-dialog-content">
          <h2 id={heading}>{label}</h2>
          {searchable && <input className="select-search" type="search" aria-label="Search options"
            placeholder="Search options" value={query} onChange={(event) => setQuery(event.currentTarget.value)} />}
          {visible.length ? <ul className="select-options" data-sheet-scroll onKeyDown={moveOptionFocus}>
            {visible.map((option, index) => {
              const checked = checkedOptions?.get(option.value) ?? (current ? option === current : undefined);
              return <li key={option.value}>
                {option.group && option.group !== visible[index - 1]?.group && <div className="select-group">{option.group}</div>}
                <button type="button" disabled={option.disabled} aria-pressed={checked}
                  onClick={() => {
                    dialog.current?.close();
                    if (option.value !== value) onChange(option.value);
                  }}>
                  {renderOption?.(option.value, option.label) ?? <span>{option.label}</span>}
                  {checkedOptions ? checked && <Check aria-hidden size={18} />
                    : checked === undefined ? null : checked ? <CircleDot aria-hidden size={18} /> : <Circle aria-hidden size={18} />}
                </button>
              </li>;
            })}
          </ul> : <p className="select-empty">No matches.</p>}
          <footer className="select-footer">
            <button type="button" className="text-button"
              data-android-back onClick={() => dialog.current?.close()}>Cancel</button>
          </footer>
        </div>}
      </dialog>, document.body)}
  </>;
}

function selectOption(node: ReactNode, group?: string) {
  if (!isValidElement<OptionProps>(node) || node.type !== 'option') return [];
  const text = Children.toArray(node.props.children).join('');
  return [{ label: text, value: String(node.props.value ?? text), disabled: node.props.disabled, group }];
}

function selectOptions(children: ReactNode) {
  return Children.toArray(children).flatMap((node) => {
    if (isValidElement<GroupProps>(node) && node.type === 'optgroup') {
      return Children.toArray(node.props.children).flatMap((entry) => selectOption(entry, node.props.label));
    }
    return selectOption(node);
  });
}
