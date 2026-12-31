// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/write-update-manifest.mjs', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const windows = `PlainDo_${version}_x64-setup.exe`;
const linux = `PlainDo_${version}_amd64.AppImage`;
const release = `https://github.com/herenowgr/PlainDo/releases/download/v${version}`;

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'plaindo-manifest-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  function artifact(name, signedVersion = version, signedName = name) {
    // Test the CLI's metadata format. Tauri verifies the cryptographic signature at install time.
    const comment = `trusted comment: timestamp:1\tfile:${signedName}\tversion:${signedVersion}`;
    const signature = Buffer.from(`untrusted comment: fixture\nplaceholder\n${comment}\nplaceholder\n`).toString('base64');
    writeFileSync(join(cwd, name), '');
    writeFileSync(join(cwd, `${name}.sig`), signature);
    return { signature, url: `${release}/${name}` };
  }
  function manifest(...args) {
    execFileSync(process.execPath, [script, ...args], { cwd, stdio: 'pipe' });
    return JSON.parse(readFileSync(join(cwd, 'latest.json'), 'utf8'));
  }
  return { artifact, manifest };
}

test('one manifest supports the Windows installer, the AppImage or both', (t) => {
  const { artifact, manifest } = fixture(t);
  const win = { 'windows-x86_64-nsis': artifact(windows) };
  const app = { 'linux-x86_64-appimage': artifact(linux) };
  assert.deepEqual(manifest(windows), { version, platforms: win });
  assert.deepEqual(manifest(linux), { version, platforms: app });
  assert.deepEqual(manifest(windows, linux), { version, platforms: { ...win, ...app } });
  const url = 'https://example.test/download';
  assert.equal(manifest(windows, url).platforms['windows-x86_64-nsis'].url, `${url}/${windows}`);
});

test('rejects mismatched signature metadata and unsupported packages', (t) => {
  const { artifact, manifest } = fixture(t);
  artifact(windows);
  artifact(linux, `${version}0`);
  assert.throws(() => manifest(windows, linux), /--app-version/);
  artifact(linux, version, windows);
  assert.throws(() => manifest(linux), /--app-version/);
  artifact(linux);
  assert.throws(() => manifest(linux, linux), /Duplicate/);
  const arm = linux.replace('_amd64', '_arm64');
  artifact(arm);
  assert.throws(() => manifest(arm), /amd64/);
});
