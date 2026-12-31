// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync, writeSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';

const [direction, mode, cutoff] = process.argv.slice(2);
const worker = new URL('../../src/sync/calendarTransfers.ts', import.meta.url).href;

// Stop after the result is available, before the next statement can change a store.
if (mode !== 'resume') {
  const { default: ts } = await import('typescript');
  registerHooks({
    load(url, context, next) {
      if (url !== worker) return next(url, context);
      const input = readFileSync(new URL(url), 'utf8');
      const source = ts.createSourceFile('calendarTransfers.ts', input, ts.ScriptTarget.Latest, true);
      const insertions = [];
      function visit(node) {
        const start = node.getStart(source);
        const line = source.getLineAndCharacterOfPosition(start).line + 1;
        if (ts.isAwaitExpression(node)) {
          insertions.push([start, 'globalThis.transferCheckpoint('], [node.end, `, ${line})`]);
        }
        if (ts.isForOfStatement(node) && node.awaitModifier) {
          assert.ok(ts.isBlock(node.statement));
          insertions.push([node.statement.getStart(source) + 1, `globalThis.transferCheckpoint(undefined, ${line});`]);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
      let code = input;
      for (const [offset, insertion] of insertions.sort(([a], [b]) => b - a)) {
        code = code.slice(0, offset) + insertion + code.slice(offset);
      }
      return { format: 'module', source: stripTypeScriptTypes(code), shortCircuit: true };
    },
  });
}

const { transferScenario } = await import('../calendarTransferScenario.mjs');
const restored = mode === 'resume' ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
const scenario = await transferScenario(direction, { linked: true, restored });
const checkpoints = [];
globalThis.transferCheckpoint = (value, line) => {
  scenario.retain();
  checkpoints.push(line);
  if (checkpoints.length === Number(cutoff)) {
    writeSync(1, JSON.stringify({ line, stores: scenario.snapshot() }));
    process.exit(0);
  }
  return value;
};
await scenario.finish();
writeSync(1, JSON.stringify({ checkpoints }));
