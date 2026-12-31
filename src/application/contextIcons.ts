// SPDX-License-Identifier: MIT
import { isSavedContext } from '@plaindo/gtdtxt-core/models/contexts';

const contextIconLabels = { default: 'Default', home: 'Home', folder: 'Folder', book: 'Book' } as const;
export type ContextIconKey = keyof typeof contextIconLabels;

function isContextIcon(value: unknown): value is ContextIconKey {
  return typeof value === 'string' && Object.hasOwn(contextIconLabels, value);
}

export function readContextIcon(icons: Readonly<Record<string, string>> | undefined, name: string): ContextIconKey {
  const icon = icons && Object.hasOwn(icons, name) ? icons[name] : undefined;
  return isContextIcon(icon) ? icon : 'default';
}

export function withContextIcon(icons: Readonly<Record<string, string>> | undefined, name: string, icon: ContextIconKey) {
  const entries = Object.entries(icons ?? {}).filter(([key, value]) =>
    key !== name && isSavedContext(key) && isContextIcon(value) && value !== 'default');
  if (isSavedContext(name) && icon !== 'default') entries.push([name, icon]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}
