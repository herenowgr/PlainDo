// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as icons from 'lucide-react';
import ts from 'typescript';
import { checkSpacing } from './check-spacing.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const registry = JSON.parse(readFileSync(resolve(root, 'docs/design-system/registry.json'), 'utf8'));
assert.equal(registry.version, 1, 'Unsupported design registry version');
const designPath = resolve(process.argv[2] ?? resolve(root, 'docs/design-system/PlainDo Design System.figcraft'));
const document = JSON.parse(execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $archive = [IO.Compression.ZipFile]::OpenRead($env:PLAIN_DO_COVERAGE_FILE)
  try {
    $reader = [IO.StreamReader]::new($archive.GetEntry('document.json').Open())
    try { [Console]::Write($reader.ReadToEnd()) } finally { $reader.Dispose() }
  } finally { $archive.Dispose() }
`], { encoding: 'utf8', env: { ...process.env, PLAIN_DO_COVERAGE_FILE: designPath }, maxBuffer: 512 * 1024 * 1024 }));
const { nodes } = document;

const entryFile = 'src/features/inbox/page.ts';
const source = ts.createSourceFile(entryFile, readFileSync(resolve(root, entryFile), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const aliases = new Map(source.statements.filter(ts.isTypeAliasDeclaration).map(node => [node.name.text, node.type]));
const kinds = new Set();
const visited = new Set();
function collectKinds(type) {
  assert(type, `Could not resolve a Page type in ${entryFile}`);
  if (visited.has(type)) return;
  visited.add(type);
  if (ts.isUnionTypeNode(type)) type.types.forEach(collectKinds);
  else if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) collectKinds(aliases.get(type.typeName.text));
  else if (ts.isTypeLiteralNode(type)) {
    const kind = type.members.find(member => ts.isPropertySignature(member) && member.name.getText(source) === 'kind')?.type;
    assert(kind, `Missing Page kind in ${entryFile}: ${type.getText(source)}`);
    for (const member of ts.isUnionTypeNode(kind) ? kind.types : [kind]) {
      assert(ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal),
        `Could not read Page kind in ${entryFile}: ${member.getText(source)}`);
      kinds.add(member.literal.text);
    }
  } else {
    throw new Error(`Could not read Page type in ${entryFile}: ${type.getText(source)}`);
  }
}
collectKinds(aliases.get('Page'));
assert(kinds.size > 0, `Could not read the App routes in ${entryFile}`);

const errors = checkSpacing(root);
const reusableNodes = new Map();
for (const pageId of document.pages) {
  const page = nodes[pageId];
  if (!['Components', 'Android widgets'].includes(page.name)) continue;
  const visit = id => {
    const node = nodes[id];
    if (['component', 'componentSet'].includes(node.type)) reusableNodes.set(id, page.name);
    else node.children?.forEach(visit);
  };
  page.children.forEach(visit);
}
const tokenIds = new Map(document.variables.variables.map(variable => [variable.name, variable.id]));
// Only an alias that points to the same token in every mode guarantees coverage.
const aliasesById = new Map();
for (const variable of document.variables.variables) {
  const modes = document.variables.collections.find(c => c.id === variable.collection)?.modes;
  const target = variable.values?.[modes?.[0]?.id]?.value;
  if (target && modes?.every(({ id }) => variable.values[id]?.type === 'alias' && variable.values[id].value === target)) {
    aliasesById.set(variable.id, target);
  }
}
function referencesToken(binding, tokenId) {
  for (let hop = 0; hop <= aliasesById.size && binding; hop++) {
    if (binding === tokenId) return true;
    binding = aliasesById.get(binding);
  }
  return false;
}
function usesToken(id, tokenId, visited = new Set()) {
  if (visited.has(id)) return false;
  visited.add(id);
  const node = nodes[id];
  const main = node?.kind?.component;
  return Boolean(node && (Object.values(node.bound ?? {}).some(binding => referencesToken(binding, tokenId)) ||
    node.children?.some(child => usesToken(child, tokenId, visited)) ||
    (main && usesToken(main, tokenId, visited))));
}
const componentIds = new Set();
const componentNodes = new Set();
const sourceFiles = new Map();
function sourceText(file) {
  if (!sourceFiles.has(file)) {
    const path = resolve(root, file);
    sourceFiles.set(file, existsSync(path) ? readFileSync(path, 'utf8') : null);
  }
  return sourceFiles.get(file);
}

for (const component of registry.components) {
  const { id, node, name, page, platforms, tokens, sources, review, tagged } = component;
  if (!id || componentIds.has(id)) errors.push(`Duplicate or missing component ID ${id}`);
  if (componentNodes.has(node)) errors.push(`Duplicate reusable FigCraft node ${node}`);
  componentIds.add(id);
  componentNodes.add(node);
  if (reusableNodes.get(node) !== page || nodes[node]?.name !== name) errors.push(`${id}: broken FigCraft link to ${page} / ${name} (${node})`);
  if (!platforms.length || platforms.some(platform => !['Android', 'Desktop'].includes(platform))) errors.push(`${id}: invalid platforms`);
  for (const token of tokens) {
    const tokenId = tokenIds.get(token);
    if (!tokenId) errors.push(`${id}: unknown FigCraft token ${token}`);
    else if (!usesToken(node, tokenId)) errors.push(`${id}: missing FigCraft binding for ${token}`);
  }
  if (!sources.length) errors.push(`${id}: missing source for ${name}`);
  if (!['component', 'pattern', 'library', 'native-review'].includes(review)) errors.push(`${id}: invalid review status ${review}`);
  for (const { file, symbol, selector, resourceId, library } of sources) {
    if (library) {
      if (library !== 'lucide-react' || !Object.hasOwn(icons, symbol)) errors.push(`${id}: unknown icon ${library}/${symbol}`);
      continue;
    }
    const contents = file && sourceText(file);
    const declared = symbol && /^\w+$/.test(symbol) && new RegExp(`\\b(?:function|fun|class|val|const)\\s+${symbol}\\b`).test(contents);
    const anchor = resourceId ? `android:id="@+id/${resourceId}"` : selector;
    if (!contents || !(anchor ? contents.includes(anchor) : declared)) errors.push(`${id}: broken source link ${file}#${symbol ?? selector ?? resourceId}`);
  }
  if (tagged && !sources.some(({ file }) => file && sourceText(file)?.split(/\r?\n/).some(line => line.trim() === `// @design-system ${id}`))) {
    errors.push(`${id}: missing @design-system comment in linked source`);
  }
}
for (const [id, page] of reusableNodes) {
  if (!componentNodes.has(id)) errors.push(`Unmapped reusable FigCraft component ${id}: ${page} / ${nodes[id].name}`);
}

const recorded = new Map();
for (const frame of registry.frames) {
  if (recorded.has(frame.id)) errors.push(`Duplicate frame mapping for ${frame.id}`);
  recorded.set(frame.id, frame);
  if (nodes[frame.id]?.name !== frame.name) errors.push(`FigCraft frame ${frame.id} no longer matches ${frame.name}`);
  const contents = frame.source && sourceText(frame.source);
  if (!contents || (frame.sourceEntry && !contents.includes(frame.sourceEntry))) {
    errors.push(`${frame.name}: broken App source link ${frame.source ?? ''}#${frame.sourceEntry ?? ''}`);
  }
  for (const token of frame.tokens ?? []) {
    const tokenId = tokenIds.get(token);
    if (!tokenId || !usesToken(frame.id, tokenId)) errors.push(`${frame.name}: missing FigCraft binding for ${token}`);
  }
}

const canvasFrames = new Set();
function collectFrames(id) {
  const node = nodes[id];
  if (node.type === 'frame') {
    if (/^(Android|Desktop|Windows) · /.test(node.name)) canvasFrames.add(id);
  } else {
    node.children?.forEach(collectFrames);
  }
}
for (const pageName of ['Home and capture', 'Lists and projects', 'Calendar', 'Checklists and Weekly Review', 'Settings, storage and backup', 'Messages and errors', 'Android widgets']) {
  const page = document.pages.map(id => nodes[id]).find(node => node.name === pageName);
  assert(page, `Missing FigCraft page ${pageName}`);
  page.children.forEach(collectFrames);
}
for (const id of canvasFrames) if (!recorded.has(id)) errors.push(`Unmapped FigCraft frame ${id}: ${nodes[id].name}`);
for (const id of recorded.keys()) if (!canvasFrames.has(id)) errors.push(`Frame ${id} is outside the FigCraft screen and widget catalog`);

for (const kind of kinds) if (!registry.routes[kind]) errors.push(`App route ${kind} has no FigCraft coverage entry`);
for (const [kind, platforms] of Object.entries(registry.routes)) {
  if (!kinds.has(kind)) errors.push(`Registered App route ${kind} no longer exists`);
  if (!Object.keys(platforms).length) errors.push(`${kind}: no platform is mapped`);
  for (const [platform, ids] of Object.entries(platforms)) {
    const names = [platform];
    for (const theme of ['Light', 'Dark', 'True Black']) {
      if (!ids.some(id => names.some(name => recorded.get(id)?.name.startsWith(`${name} · ${theme} · `)))) {
        errors.push(`${kind}: missing ${platform} ${theme} frame`);
      }
    }
    for (const id of ids) if (!recorded.has(id)) errors.push(`${kind}: unknown registered frame ${id}`);
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else console.log(`Design registry: ${componentIds.size} reusable FigCraft components, ${kinds.size} App routes, ${recorded.size} mapped frames`);
