// SPDX-License-Identifier: MIT
export * from '@plaindo/gtdtxt-core/models/weeklyReview';

export function isWeeklyReviewOccurrenceKey(occurrence: unknown): occurrence is string {
  return typeof occurrence === 'string' && /^(?:[tpwh][0-9]+|[a-z0-9]{6}):\d{4}-\d{2}-\d{2}$/u.test(occurrence);
}
