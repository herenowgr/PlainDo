// SPDX-License-Identifier: MIT
import type { ReactNode, RefObject } from 'react';
import { windowsDesktop } from '../../platform/windows.ts';

/** One group of settings. Android: the title above a soft panel (DS-SETTINGS-01). Windows: the title inside the section. */
export function SettingsGroup({ title, id, action, headingRef, focusable = false, className = '', children }: {
  title: string;
  /** The id of the heading. */
  id: string;
  /** A button at the end of the title row. */
  action?: ReactNode;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  focusable?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const heading = <h2 id={id} ref={headingRef} tabIndex={focusable ? -1 : undefined}>{title}</h2>;
  const head = action === undefined ? heading : <div className="title-row section-action-heading">{heading}{action}</div>;
  const section = `settings-section ${className}`.trim();
  return windowsDesktop ? <section className={section} aria-labelledby={id}>{head}{children}</section>
    : <section className="settings-group" aria-labelledby={id}>{head}<div className={section}>{children}</div></section>;
}
