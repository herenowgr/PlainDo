// SPDX-License-Identifier: MIT
// Write latest.json beside the first signed package. Both targets share one release.
// Usage: node scripts/write-update-manifest.mjs <installer.exe or AppImage> [AppImage] [release URL]
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const { version } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const packages = process.argv.slice(2);
const release = /^https?:\/\//i.test(packages.at(-1)) ? packages.pop() : `https://github.com/herenowgr/PlainDo/releases/download/v${version}`;
if (!packages.length) throw new Error('Give a signed installer or AppImage.');

const platforms = {};
for (const file of packages) {
  const name = basename(file);
  let target;
  if (name.endsWith(`_${version}_x64-setup.exe`)) target = 'windows-x86_64-nsis';
  else if (name === `PlainDo_${version}_amd64.AppImage`) target = 'linux-x86_64-appimage';
  else throw new Error(`Give the x64 installer or amd64 AppImage of version ${version}.`);
  if (platforms[target]) throw new Error(`Duplicate package for ${target}.`);
  if (!statSync(file).isFile()) throw new Error(`Expected a file at ${file}.`);

  const signature = readFileSync(`${file}.sig`, 'utf8').trim();
  // The filename also contains the version. Read the separate field checked by Tauri.
  const comment = Buffer.from(signature, 'base64').toString('utf8').split(/\r?\n/)[2];
  const fields = comment?.startsWith('trusted comment: ') ? comment.split('\t') : [];
  if (!fields.includes(`file:${name}`) || fields.find(field => field.startsWith('version:')) !== `version:${version}`) {
    throw new Error(`Sign ${name} with --app-version ${version}.`);
  }
  platforms[target] = { signature, url: `${release}/${encodeURIComponent(name)}` };
}
writeFileSync(join(dirname(packages[0]), 'latest.json'), `${JSON.stringify({ version, platforms }, null, 2)}\n`);
console.log(`latest.json for ${version}`);
