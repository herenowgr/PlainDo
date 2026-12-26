// SPDX-License-Identifier: MIT
import { Trash2 } from 'lucide-react';
import type { Ref } from 'react';

export function EditorDelete({ label, onClick, disabled, buttonRef }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return <button type="button" className="text-button delete-record-button editor-delete" aria-label={label}
    disabled={disabled} onClick={onClick} ref={buttonRef}>
    <Trash2 aria-hidden size={16} /> Delete
  </button>;
}
