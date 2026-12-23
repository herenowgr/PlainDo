// SPDX-License-Identifier: MIT
export * from '@plaindo/gtdtxt-core/models/document';
import { listNames as coreListNames } from '@plaindo/gtdtxt-core/models/document';

/** The App uses the protocol's full name for horizons.txt on every screen. */
export const listNames: typeof coreListNames = { ...coreListNames, 'horizons.txt': 'Horizons of Focus' };
