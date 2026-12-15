// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { env } from 'node:process';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

const nativeDevHost = env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ["plaindo-source", ...defaultClientConditions] },
  envPrefix: ['VITE_', 'TAURI_ENV_PLATFORM'],
  clearScreen: false,
  server: {
    host: nativeDevHost || '127.0.0.1',
    port: 5173,
    strictPort: true,
    hmr: nativeDevHost ? { host: nativeDevHost } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
});
