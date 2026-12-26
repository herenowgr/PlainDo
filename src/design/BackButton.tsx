// SPDX-License-Identifier: MIT
import type { ComponentProps } from 'react';
import { ArrowLeft } from 'lucide-react';
import { windowsDesktop } from '../platform/windows.ts';

// @design-system FC-72725
// @design-system A18
/** The link above a page title that returns to the previous page. It looks the same on every page. */
export function BackButton({ children = 'Back', ...props }: ComponentProps<'button'>) {
  return <button type="button" className={windowsDesktop ? 'text-button desktop-back' : 'text-button'} {...props}>
    <ArrowLeft aria-hidden size={windowsDesktop ? '1em' : 18} /> {children}
  </button>;
}
