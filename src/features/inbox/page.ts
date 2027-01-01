// SPDX-License-Identifier: MIT
import type { CalendarOccurrence } from '../../calendar/events.ts';
import type { CalendarRange } from '../calendar/CalendarEvents.tsx';
import type { EnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import type { EditableFile, Fields, RelationshipDraft } from '../../application/recordEditor.ts';
import { rebaseDraftPrerequisites } from '../../application/recordEditor.ts';
import type { ReviewSession } from '../../application/weeklyReviewSession.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { indexIdentities, locateSelection, metadataValues } from '../../core/rules/relationships.ts';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import type { CollectionFile } from '../../core/models/document.ts';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';
import type { SharedDraft } from '../../platform/androidApp.ts';
import { weeklyReview } from '../../core/models/weeklyReview.ts';
import type { DesktopSetting } from '../desktop/DesktopSettings.tsx';

export type ListPage = 'Home' | 'Next Actions' | CollectionFile;

export type ContextPage = { kind: 'context'; name: string };

type OverviewSubset = 'overdue' | 'follow-ups';

type ProjectPage = { kind: 'project'; raw: string };

type SearchPage = { kind: 'search'; from: ReturnType<typeof list> | ContextPage | CalendarPage | ProjectPage | { kind: 'views'; id?: string } };

export type QueryPage = SearchPage | ContextPage | { kind: 'views'; id?: string; editing?: boolean; filters?: ViewFilters; origin?: SearchPage | ContextPage | ReturnType<typeof list> };

type CalendarPage = { kind: 'calendarShortcut'; back?: Page; launcher?: true; connectOnOpen?: boolean; range?: CalendarRange; event?: CalendarOccurrence };

export type ListScreen = { kind: 'list'; name: ListPage; backTo?: ListPage; subset?: OverviewSubset; projectArea?: { id: string; from: ProjectPage } };

export type SubtaskReturn = {
  unsaved: boolean;
  text: string;
  fields: Fields;
  energy?: EnergyContext | '';
  links: RelationshipDraft;
  externalEdits: { removed: number[]; added: string[]; alreadyLinked?: boolean };
  staged: AttachmentUpload[];
  newProjects: Record<string, string>;
  newContexts: string[];
  raw?: string;
  plainTextStart?: string;
  scrollTop: number;
  childLine?: number;
  filesOpen?: boolean;
};

export type EditorOrigin = QueryPage | ReviewPage | CalendarPage | ListScreen;

export type Page =
  | CalendarPage
  | ListScreen
  | QueryPage
  | { kind: 'closedRecord'; source: LocatedRecord; from: QueryPage }
  | ProjectPage
  | { kind: 'capture'; from: ListPage }
  | { kind: 'share'; from: ListPage; draft: SharedDraft; confirmDiscard?: boolean }
  | { kind: 'checklists'; back?: ReviewPage }
  | { kind: 'checklist'; path: string; back: Page; review?: ReturnType<typeof weeklyReview>; session?: ReviewSession; notice?: string }
  | { kind: 'settings'; from: ListPage; section?: DesktopSetting }
  | { kind: 'weeklyReview'; from: ListPage }
  | { kind: 'telegram'; from: ListPage }
  | { kind: 'help'; from: ListPage }
  | { kind: 'chooseMove'; copyItem?: boolean; from: ListPage; item: LocatedRecord; fromProject?: string; returnTo?: EditorOrigin; draft?: string; desktopTrigger?: HTMLElement; parentEditor?: EditorPage }
  | { kind: 'moveToCalendar'; from: ListPage; item: LocatedRecord; fromProject?: string; returnTo?: EditorOrigin; draft?: string; date?: string; time?: string }
  | { kind: 'chooseCalendarList'; event: CalendarOccurrence; copy: boolean; returnTo?: QueryPage | CalendarPage }
  | { kind: 'editor'; copyItem?: boolean; from: ListPage; item?: LocatedRecord; destination: EditableFile; draft?: string;
      fromProject?: string; initialProject?: string; initialContext?: string; openDetails?: boolean; startInPlainText?: boolean; chooseDestination?: boolean; focusField?: string; parent?: LocatedRecord; returnTo?: EditorOrigin;
      parentEditor?: EditorPage;
      resume?: SubtaskReturn;
      subtaskChange?: true;
      desktopTrigger?: HTMLElement;
      calendarTransfer?: { event: CalendarOccurrence; id: string; copy: boolean; dragTrigger?: HTMLElement };
      shared?: { draft: SharedDraft; raw: string; uploads: AttachmentUpload[] } };

export type EditorPage = Extract<Page, { kind: 'editor' }>;

export function relocateParentDraft(editor: EditorPage, before: readonly LocatedRecord[], after: LocatedRecord[]): EditorPage {
  return relocate(editor);

  function relocate(editor: EditorPage, child?: LocatedRecord): EditorPage {
    const { item, parentEditor, resume } = editor;
    if (!item) return editor;
    const current = locateSelection(before, item);
    const [id] = metadataValues(item, 'id');
    // Removing a subtask can shift its parent and remove a prerequisite link from it.
    const found = current && (locateSelection(after, current) ??
      (id && !indexIdentities(before).issue(current) ? indexIdentities(after).resolve(id) : undefined));
    const updated = found?.file === item.file ? found : undefined;
    const prerequisites = updated && rebaseDraftPrerequisites(item, updated);
    return {
      ...editor, item: updated ?? item,
      resume: resume && {
        ...resume,
        raw: prerequisites ? prerequisites.line(resume.raw) : resume.raw,
        plainTextStart: prerequisites ? prerequisites.line(resume.plainTextStart) : resume.plainTextStart,
        links: prerequisites && resume.links ? prerequisites.links(resume.links) : resume.links,
        childLine: resume.childLine === undefined ? undefined : child?.line,
      },
      parentEditor: parentEditor && relocate(parentEditor, updated),
    };
  }
}

export const browsingPages: ReadonlySet<Page['kind']> = new Set(['list', 'capture', 'context', 'search', 'project', 'closedRecord', 'calendarShortcut', 'checklists', 'settings', 'help']);

export function canOpenCaptureEntry(page: Page, covered: boolean, priorityEntry: boolean) {
  const browsing = page.kind === 'views' ? !page.editing : browsingPages.has(page.kind);
  return !covered && (page.kind === 'list' || priorityEntry && browsing);
}

export type ReviewPage = Extract<Page, { kind: 'checklist' }> & { session: ReviewSession };

export function list(name: ListPage) {
  return { kind: 'list' as const, name };
}

export function sameScreen(a: Page, b: Page) {
  return a.kind === 'list' && b.kind === 'list' ? a.name === b.name
    : a.kind === 'project' && b.kind === 'project' ? a.raw === b.raw : a.kind === b.kind;
}

export function browseKey(value: Page) {
  if (value.kind === 'project') return `project:${value.raw}`;
  if (value.kind === 'list' && value.name !== 'Home') return `list:${value.name}:${value.subset ?? ''}`;
  if (value.kind === 'context') return `context:${value.name}`;
}

export function browse(name: ListPage, projectRaw?: string, returnTo?: EditorOrigin): Page {
  if (returnTo) return returnTo;
  return projectRaw === undefined ? list(name) : { kind: 'project', raw: projectRaw };
}
