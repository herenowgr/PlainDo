// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
export function isStrongEtag(value: unknown): value is string {
  return typeof value === 'string' && /^"[^"\r\n]*"$/u.test(value);
}
