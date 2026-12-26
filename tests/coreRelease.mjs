// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

const manifest = new URL('../node_modules/@plaindo/gtdtxt-core/package.json', import.meta.url);
export const usesPublishedCoreV010 = JSON.parse(readFileSync(manifest, 'utf8')).version === '0.1.0';
