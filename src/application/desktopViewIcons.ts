// SPDX-License-Identifier: MIT
import type { AttachmentService } from '../platform/webdav.ts';

export const viewIconDefaults = {
  List: 'list', Bookmark: 'star', Focus: 'bolt', Inbox: 'inbox', Folder: 'briefcase',
  Calendar: 'calendar', Home: 'home', Clock: 'hourglass', Reference: 'book', Checklist: 'list',
  Reminder: 'flag', Context: 'target', Compass: 'target', Layers: 'layers', Archive: 'layers',
} as const;
export type DesktopViewIcon = keyof typeof viewIconDefaults;

const path = '.gtd/windows-view-icons.json';

function displayIcons(saved: Record<string, unknown>): Record<string, DesktopViewIcon> {
  return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, DesktopViewIcon] =>
    typeof entry[1] === 'string' && Object.hasOwn(viewIconDefaults, entry[1])));
}

export async function savedDesktopViewIcons(service: AttachmentService) {
  const result = await service.readText(path);
  if (result.status === 404) return {};
  if (result.status !== 200 || result.malformed) throw new Error('The saved view icons could not be opened.');
  return displayIcons(result.text ? JSON.parse(result.text) : {});
}

export async function writeDesktopViewIcon(service: AttachmentService, id: string, icon?: DesktopViewIcon) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await service.readText(path);
    if (result.status !== 404 && (result.status !== 200 || !result.etag || result.malformed)) throw new Error('The saved view icons could not be opened.');
    // Keep every other entry, also an icon from a newer PlainDo that this version cannot show.
    const saved = (result.text ? JSON.parse(result.text) : {}) as Record<string, unknown>;
    if (saved[id] === icon) return displayIcons(saved);
    if (icon) saved[id] = icon;
    else delete saved[id];
    const written = await service.writeText(path, `${JSON.stringify(saved, null, 2)}\n`, result.etag ? { etag: result.etag } : { create: true });
    if (written.status === 412) continue;
    if (written.status >= 200 && written.status < 300) return displayIcons(saved);
    throw new Error('The view icon could not be saved.');
  }
  throw new Error('View icons changed while saving. Try again.');
}
