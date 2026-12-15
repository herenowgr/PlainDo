// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
export function connectionProblemKind(message: string) {
  if (/unreachable|\boffline\b|network is not available/iu.test(message)) return 'offline';
  if (/reconnect to caldav|HTTP 401/iu.test(message)) return 'credentials';
  return 'error';
}
