// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const parent = await realpath(process.env.CALDAV_TEST_TEMP || tmpdir());
const isolated = await realpath(await mkdtemp(join(parent, 'caldav-core-node-')));
assert.equal(dirname(isolated), parent);

try {
  const modules = join(isolated, 'node_modules');
  await mkdir(modules);
  const staged = new Set();
  async function stage(name) {
    if (staged.has(name)) return;
    staged.add(name);
    const source = await realpath(join(root, 'node_modules', name));
    const destination = join(modules, name);
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
    await cp(source, destination, { recursive: true, dereference: true });
    for (const dependency of Object.keys(manifest.dependencies ?? {})) await stage(dependency);
  }

  await stage('@plaindo/dav-core');
  await cp(join(root, 'tests', 'caldavCore.test.mjs'), join(isolated, 'caldavCore.test.mjs'));
  const childEnv = { ...process.env };
  delete childEnv.NODE_OPTIONS;
  const result = spawnSync(process.execPath, ['--test', 'caldavCore.test.mjs'], {
    cwd: isolated, env: childEnv, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(isolated, { recursive: true, force: true });
}
