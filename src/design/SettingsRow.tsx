// SPDX-License-Identifier: MIT
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import './settings-row.css';

export function SettingsRow({ label, value, children }: { label: ReactNode; value?: string; children?: ReactNode }) {
  return <span className="settings-row">
    <span>{label}</span>
    {value !== undefined && <span className="settings-row-value">
      <span>{value}</span><ChevronRight aria-hidden size={16} />
    </span>}
    {children}
  </span>;
}
