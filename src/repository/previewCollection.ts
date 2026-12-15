// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { emptyCollection } from '../core/models/collection.ts';
import type { Collection } from '../core/models/collection.ts';
import { collectionFiles } from '../core/models/document.ts';
import type { OccurrenceProof } from '../application/recurringActions.ts';
import type { TicklerHold } from '../application/ticklers.ts';

type PreviewStorage = Pick<Storage, 'getItem' | 'setItem'>;

type PreviewSnapshot = {
  collection: Collection;
  occurrences?: OccurrenceProof[];
  ticklerHold?: TicklerHold;
};

export type PreviewState = PreviewSnapshot & {
  undo: (PreviewSnapshot & { message: string; kind?: string; count?: number; noticeUntil?: number; activated?: string[]; ticklerAlert?: { day: string; id: string } }) | null;
};

const storageKey = 'gtd-txt.preview.collection.v1';

function isCollection(value: unknown): value is Collection {
  if (!value || typeof value !== 'object') return false;
  return collectionFiles.every((file) => typeof Reflect.get(value, file) === 'string');
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isSnapshot(value: PreviewSnapshot | null | undefined): value is PreviewSnapshot {
  return !!value && isCollection(value.collection) &&
    (value.occurrences === undefined || (Array.isArray(value.occurrences) &&
      value.occurrences.every((proof) => proof && typeof proof.archived === 'string' && stringList(proof.next)))) &&
    (value.ticklerHold === undefined || (!!value.ticklerHold && typeof value.ticklerHold.date === 'string' && stringList(value.ticklerHold.lines)));
}

export function isPreviewState(value: unknown): value is PreviewState {
  const state = value as PreviewState | null;
  return !!state && isSnapshot(state) &&
    (state.undo === null || (isSnapshot(state.undo) && typeof state.undo.message === 'string' &&
      (state.undo.ticklerAlert === undefined || (typeof state.undo.ticklerAlert?.day === 'string' &&
        typeof state.undo.ticklerAlert.id === 'string')) &&
      (state.undo.activated === undefined || stringList(state.undo.activated))));
}

export function readPreview(storage: PreviewStorage): PreviewState {
  const saved = storage.getItem(storageKey);
  if (saved !== null) {
    const state: unknown = JSON.parse(saved);
    if (isPreviewState(state)) return state;
    throw new Error('The saved test collection could not be read.');
  }
  return {
    collection: {
      ...emptyCollection(),
      'inbox.txt': 'Renew passport\n2026-12-10 Review notes id:sample-notes custom:personal url:https://example.org/notes url:https://example.org/agenda\n',
      'todo.txt': 'Buy groceries @shopping id:sample-shopping\nCook dinner @home after:sample-shopping\nChoose paint samples +kitchen @shopping\nWater plants rec:3d\n',
      'projects.txt': 'Kitchen renovation completed +kitchen\n',
      'waitingfor.txt': '2026-12-10 Receive a quote +kitchen who:Contractor due:2026-12-20\n',
      'somedaymaybe.txt': 'Learn Italian\n',
      'ticklers.txt': 'Renew insurance t:2027-01-10\n',
      'reference.txt': 'Kitchen measurements file:documents/kitchen.txt\n',
      'horizons.txt': 'Maintain physical and mental wellbeing h:2\nBuild financial independence h:3\n',
      'done.txt': 'x 2026-12-10 2026-12-05 Return library books\nx 2026-12-09 Buy spare decorations status:cancelled\n',
    },
    undo: null,
  };
}

export function writePreview(storage: PreviewStorage, state: PreviewState): PreviewState {
  // One storage value keeps both files and the undo snapshot together.
  storage.setItem(storageKey, JSON.stringify(state));
  return state;
}
