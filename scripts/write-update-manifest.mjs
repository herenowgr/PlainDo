// SPDX-License-Identifier: MIT
// Writes latest.json next to the Windows installer. Installed copies of PlainDo read it from the same GitHub release.
// Sign the installer first: npm run tauri signer sign -- --private-key-path <key> --app-version <version> <installer>
// Usage: node scripts/write-update-manifest.mjs <installer> [release address]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const [installer, address] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
if (!installer?.endsWith(`_${version}_x64-setup.exe`)) throw new Error(`Give the x64 installer of version ${version}.`);
const signature = readFileSync(`${installer}.sig`, 'utf8').trim();
// The signature names the version it was made for. PlainDo refuses any other.
if (!Buffer.from(signature, 'base64').toString('utf8').includes(version)) throw new Error(`Sign the installer with --app-version ${version}.`);
const release = address ?? `https://github.com/herenowgr/PlainDo/releases/download/v${version}`;
const manifest = { version, platforms: { 'windows-x86_64-nsis': { signature, url: `${release}/${encodeURIComponent(basename(installer))}` } } };
writeFileSync(join(dirname(installer), 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`latest.json for ${version}`);
