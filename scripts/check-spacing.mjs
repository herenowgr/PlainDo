// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import ts from 'typescript';
import { spacingExceptions } from './spacing-exceptions.mjs';

const spacing = /^(?:(?:padding|margin)(?:-.*)?|(?:grid-)?(?:(?:column|row)-)?gap|--.*-(?:gap|padding|margin))$/i;
const length = /(?<![\w.])(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:[a-z]+|%)/gi;

function literal(value) {
  return value.match(length)?.some(size => parseFloat(size) !== 0);
}

function inlineLiteral(node) {
  if (ts.isConditionalExpression(node)) return inlineLiteral(node.whenTrue) || inlineLiteral(node.whenFalse);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return inlineLiteral(node.expression);
  if (ts.isPrefixUnaryExpression(node)) return inlineLiteral(node.operand);
  if (ts.isNumericLiteral(node)) return Number(node.text) !== 0;
  if (ts.isStringLiteralLike(node)) return literal(node.text);
  if (ts.isTemplateExpression(node)) return literal(node.head.text) || node.templateSpans.some(span => literal(span.literal.text));
  return false;
}

function checkFile(file, text, exceptions) {
  const errors = [];
  if (file.endsWith('.css')) {
    postcss.parse(text, { from: file }).walkDecls(decl => {
      if (!spacing.test(decl.prop) || !literal(decl.value)) return;
      const key = file + ' ' + decl.parent.selector + ' { ' + decl.toString() + ' }';
      if (!exceptions.delete(key)) errors.push(file + ':' + decl.source.start.line + ': use spacing tokens for ' + decl);
    });
  } else {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    function visit(node) {
      if (ts.isPropertyAssignment(node)) {
        const name = node.name.getText(source).replace(/['"]/g, '').replace(/[A-Z]/g, c => '-' + c.toLowerCase());
        if (spacing.test(name) && inlineLiteral(node.initializer)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          errors.push(file + ':' + (line + 1) + ': use spacing tokens for ' + node.getText(source));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return errors;
}

export function checkSpacing(root) {
  const exceptions = new Set(spacingExceptions);
  const errors = [];
  for (const path of readdirSync(resolve(root, 'src'), { recursive: true })) {
    const file = 'src/' + path.replaceAll('\\', '/');
    if (!/\.(css|[jt]sx?)$/.test(file)) continue;
    errors.push(...checkFile(file, readFileSync(resolve(root, file), 'utf8'), exceptions));
  }
  for (const key of exceptions) errors.push('Unused spacing exception: ' + key);
  return errors;
}

assert.equal(checkFile('sample.css', '.new { gap: 8px; padding: 0 var(--space-2); }', new Set()).length, 1);
assert.equal(checkFile('sample.tsx', '<div style={{ marginInline: 9, rowGap: "1rem", padding: open ? 11 : 0 }} />').length, 3);
