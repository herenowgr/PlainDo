// SPDX-License-Identifier: MIT
// Optional, local-only project icon preference kept in the collection journal (`projectIcons`).
// Not a GTD field: it is never written to todo.txt files or sent to a server.

export const projectIconLabels = { folder: 'Folder', star: 'Star', book: 'Book', flag: 'Flag' } as const;
export type ProjectIconKey = keyof typeof projectIconLabels;
export const defaultProjectIcon: ProjectIconKey = 'folder';

const iconIdPattern = /^(?:id|tag):\S{1,128}$/u;

export function isProjectIconKey(value: unknown): value is ProjectIconKey {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(projectIconLabels, value);
}

// Identity inputs taken from one open project record: its `id:` metadata values and its project tags.
export interface ProjectIdentityParts { ids: readonly string[]; tags: readonly string[] }
export interface ProjectIdentityCounts { ids: ReadonlyMap<string, number>; tags: ReadonlyMap<string, number> }

function tally(target: Map<string, number>, values: readonly string[]) {
  // Each record counts a value at most once, but every value it carries is counted,
  // so another record cannot claim an ID or tag that this record also holds.
  for (const value of new Set(values.map((item) => item.trim()).filter(Boolean))) {
    target.set(value, (target.get(value) ?? 0) + 1);
  }
}

// Pure; callers memoize it on their records list and pass only open project records.
export function countProjectIdentities(openProjects: Iterable<ProjectIdentityParts>): ProjectIdentityCounts {
  const ids = new Map<string, number>();
  const tags = new Map<string, number>();
  for (const parts of openProjects) {
    tally(ids, parts.ids);
    tally(tags, parts.tags);
  }
  return { ids, tags };
}

function single(values: readonly string[], counts: ReadonlyMap<string, number>, prefix: 'id' | 'tag') {
  if (values.length !== 1) return undefined;
  const value = values[0].trim();
  const candidate = `${prefix}:${value}`;
  return value && counts.get(value) === 1 && iconIdPattern.test(candidate) ? candidate : undefined;
}

// Exactly one ID that is unique among open projects; otherwise exactly one project tag that is unique.
// Anything else returns undefined: default icon, no editor. Never derived from titles or raw text.
export function projectIconIdFor(parts: ProjectIdentityParts, counts: ProjectIdentityCounts): string | undefined {
  return single(parts.ids, counts.ids, 'id') ?? single(parts.tags, counts.tags, 'tag');
}

function isIconMap(icons: unknown): icons is Record<string, unknown> {
  return !!icons && typeof icons === 'object' && !Array.isArray(icons);
}

// Any malformed map, key or value reads as the default icon.
export function readProjectIcon(icons: unknown, iconId: string | undefined): ProjectIconKey {
  if (!iconId || !isIconMap(icons) || !Object.prototype.hasOwnProperty.call(icons, iconId)) return defaultProjectIcon;
  const value = icons[iconId];
  return isProjectIconKey(value) ? value : defaultProjectIcon;
}

// Rebuilds the map from valid entries only; the default icon is stored as absence, and an empty map as undefined
// so journals without customised icons stay byte-compatible with older builds.
export function withProjectIcon(icons: unknown, iconId: string, icon: ProjectIconKey): Record<string, string> | undefined {
  const next: Record<string, string> = {};
  if (isIconMap(icons)) {
    for (const [key, value] of Object.entries(icons)) {
      if (key !== iconId && iconIdPattern.test(key) && isProjectIconKey(value) && value !== defaultProjectIcon) next[key] = value;
    }
  }
  if (iconIdPattern.test(iconId) && icon !== defaultProjectIcon) next[iconId] = icon;
  return Object.keys(next).length ? next : undefined;
}
