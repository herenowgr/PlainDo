// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionFiles } from '../src/core/models/document.ts';
import { parseDocument, parseRecord } from '../src/core/parser/parseDocument.ts';
import { serializeDocument } from '../src/core/serializer/serializeDocument.ts';

test('preserves UTF-8 bytes, BOM, whitespace and final line endings', () => {
  const examples = [
    '',
    '\uFEFF',
    '\n',
    '\r\n\r\n',
    '\uFEFF(A) 2026-12-10 Συνάντηση  +Σπίτι @Τηλέφωνο\r\n\t \r\n',
    'legacy text\r\n??? unexpected format weird:\nlast line with spaces  ',
    'x Legacy closed record\r',
  ];

  for (const text of examples) {
    assert.deepEqual(Buffer.from(serializeDocument(parseDocument(text))), Buffer.from(text));
  }
});

test('ships the nine standard collection filenames', () => {
  assert.deepEqual(collectionFiles, [
    'inbox.txt', 'todo.txt', 'projects.txt', 'waitingfor.txt', 'somedaymaybe.txt',
    'ticklers.txt', 'reference.txt', 'horizons.txt', 'done.txt',
  ]);
});

test('reads tags, optional ID, repeated links and first-colon metadata', () => {
  const item = parseRecord(
    '(A) 2026-12-10 Διάβασε +one +two @phone @home id:12 ' +
      'url:https://example.org:8080/a url:https://example.org/b ' +
      'file:notes/α.txt file:notes/β.txt custom:a:b',
  );
  assert.deepEqual(item, {
    status: 'open',
    priority: 'A',
    creationDate: '2026-12-10',
    description: 'Διάβασε',
    projects: ['one', 'two'],
    contexts: ['phone', 'home'],
    metadata: [
      { key: 'id', value: '12' },
      { key: 'url', value: 'https://example.org:8080/a' },
      { key: 'url', value: 'https://example.org/b' },
      { key: 'file', value: 'notes/α.txt' },
      { key: 'file', value: 'notes/β.txt' },
      { key: 'custom', value: 'a:b' },
    ],
  });
  assert.equal(parseRecord('https://example.org:8080/inbox').description, 'https://example.org:8080/inbox');
});

test('reads legacy completion, cancellation and blank lines', () => {
  assert.deepEqual(parseRecord('x Buy paint'), {
    status: 'completed',
    description: 'Buy paint',
    projects: [],
    contexts: [],
    metadata: [],
  });
  const item = parseRecord('x 2026-12-12 2026-12-10 Buy paint pri:A status:cancelled');
  assert.equal(item.status, 'cancelled');
  assert.equal(item.closureDate, '2026-12-12');
  assert.equal(item.creationDate, '2026-12-10');
  assert.equal(parseRecord('  \t'), null);
});

test('preserves surrounding lines when a raw line is replaced', () => {
  const document = parseDocument('  πρώτο\r\n(A) old  url:https://example.org:80\nlast  ');
  const raw = '(A) new  url:https://example.org:80';
  document.lines[1] = { ...document.lines[1], raw, record: parseRecord(raw) };
  assert.equal(
    serializeDocument(document),
    '  πρώτο\r\n(A) new  url:https://example.org:80\nlast  ',
  );
});
