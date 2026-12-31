// SPDX-License-Identifier: MIT
import type { StorageProvider } from '../../application/storageSwitch.ts';

export function storageErrorMessage(error: unknown, provider: StorageProvider = 'webdav') {
  if (error instanceof Error && error.message) return error.message;
  return provider === 'folder' ? 'The local collection could not be opened.' : 'The WebDAV connection could not be opened.';
}
