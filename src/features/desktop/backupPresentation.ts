// SPDX-License-Identifier: MIT
export function displayWindowsPath(path: string) {
  const uncPrefix = '\\\\?\\UNC\\';
  if (path.slice(0, uncPrefix.length).toUpperCase() === uncPrefix) {
    return '\\\\' + path.slice(uncPrefix.length);
  }
  return path.replace(/^\\\\\?\\(?=[a-z]:\\)/iu, '');
}

export function problemText(error: unknown, fallback: string) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return typeof error === 'string' ? error : fallback;
}
