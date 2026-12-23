// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeTextChanges } from '../src/features/webdav/conflictChanges.ts';

test('conflict previews match repeated and blank lines after normalizing BOM and line endings', () => {
  assert.deepEqual(
    summarizeTextChanges('\uFEFFkeep\r\nrepeat\r\n\r\nprevious\r\nrepeat\r\nend\r\n',
      'keep\nrepeat\n\nnext\nrepeat\nend\n'),
    { removed: ['previous'], added: ['next'] },
  );
  assert.deepEqual(summarizeTextChanges('first\n\nrepeat\nrepeat\nlast', 'first\nrepeat\nlast'),
    { removed: ['', 'repeat'], added: [] });
});

test('conflict previews retain the fallback for large replacement ranges', () => {
  const lines = (prefix, count) => Array.from({ length: count }, (_, index) => prefix + index);
  const previous = lines('previous ', 499);
  const next = lines('next ', 499);
  assert.deepEqual(summarizeTextChanges(previous.join('\n'), next.join('\n')),
    { removed: previous, added: next });
  assert.equal(summarizeTextChanges(previous.join('\n'), [...next, 'extra'].join('\n')), undefined);
});
