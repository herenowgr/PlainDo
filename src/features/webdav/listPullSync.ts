// SPDX-License-Identifier: MIT
export type ListSyncPhase = 'idle' | 'automatic' | 'manual' | 'queued';
export type ListSyncRequest = 'automatic' | 'manual' | 'pull';

export function listSyncRequest(phase: ListSyncPhase, request: ListSyncRequest): ListSyncPhase {
  if (phase !== 'idle') return request === 'pull' ? 'queued' : phase;
  return request === 'automatic' ? 'automatic' : 'manual';
}

export function shouldRunQueuedPull(phase: ListSyncPhase, needsCredentials: boolean): boolean {
  return phase === 'queued' && !needsCredentials;
}
