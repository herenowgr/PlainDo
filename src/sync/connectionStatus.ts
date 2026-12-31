// SPDX-License-Identifier: MIT
export function connectionProblemKind(message: string) {
  if (/unreachable|\boffline\b|network is not available/iu.test(message)) return 'offline';
  if (/reconnect to caldav|HTTP 401/iu.test(message)) return 'credentials';
  return 'error';
}
