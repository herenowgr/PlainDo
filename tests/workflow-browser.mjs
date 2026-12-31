// SPDX-License-Identifier: MIT
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));

async function serve(mode, cacheDir) {
  const http = createHttpServer();
  const closeHttp = () => new Promise(resolve => http.close(resolve));
  let vite;
  try {
    await new Promise((resolve, reject) => http.once('error', reject).listen(0, '127.0.0.1', resolve));
    const { port } = http.address();
    if ([5173, 8791, 8792].includes(port)) throw new Error(`Unexpected port ${port}`);
    vite = await createServer({
      root, mode, cacheDir,
      resolve: mode === 'third' ? { alias: { './desktopAdapter.ts': join(root, 'tests/third-desktop.mjs') } } : {},
      configLoader: 'runner', logLevel: 'error',
      define: { 'import.meta.env.TAURI_ENV_PLATFORM': JSON.stringify(mode === 'android-preview' ? 'android' : mode) },
      server: { middlewareMode: true, hmr: { server: http, clientPort: port }, watch: null, fs: { allow: [root, cacheDir] } },
      optimizeDeps: {
        entries: ['tests/*.fixture.jsx'],
        esbuildOptions: { plugins: [{
          name: 'resolve-installed-relative-imports',
          setup(build) {
            // Resolve installed files when the sandbox blocks listing parent directories.
            build.onResolve({ filter: /^\./ }, ({ importer, path }) => {
              if (!/[\\/]node_modules[\\/]/.test(importer)) return;
              try { return { path: createRequire(importer).resolve(path) }; }
              catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
            });
          },
        }] },
      },
    });
    http.on('request', vite.middlewares);
    return {
      origin: `http://127.0.0.1:${port}`,
      close: () => Promise.all([closeHttp(), vite.close()]),
    };
  } catch (error) {
    await Promise.all([closeHttp(), vite?.close()]);
    throw error;
  }
}

export const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });

export function workflowPages({ native = false } = {}) {
  const path = process.env.PLAINDO_PLAYWRIGHT_PATH;
  if (!path) throw new Error('Set PLAINDO_PLAYWRIGHT_PATH to the path of an installed playwright package. Chrome must be installed.');
  const { chromium } = createRequire(import.meta.url)(resolve(path));
  const servers = new Map();
  let browser;
  let cache;
  before(async () => {
    cache = await mkdtemp(join(tmpdir(), 'plaindo-workflows-'));
    const args = ['--no-sandbox', '--disable-gpu'];
    if (native) args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream');
    browser = await chromium.launch({ channel: 'chrome', args });
  });
  after(async () => {
    try {
      await browser?.close();
    } finally {
      try { await Promise.all([...servers.values()].map(server => server.close())); }
      finally { if (cache) await rm(cache, { force: true, recursive: true }); }
    }
  });

  return async (t, name, platform = 'android', inspect) => {
    if (!servers.has(platform)) {
      const mode = platform === 'desktop' ? 'windows' : platform === 'android' ? 'android-preview' : platform;
      servers.set(platform, await serve(mode, join(cache, platform)));
    }
    const { origin } = servers.get(platform);
    const page = await browser.newPage();
    t.after(async () => {
      try { await inspect?.(page); }
      finally { await page.close(); }
    });
    page.setDefaultTimeout(4000);
    const start = native ? 'window.isTauri = true;' : '';
    const editorMarkup = native ? '' : '<footer></footer><p role="alert"></p>';
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === origin + '/fixture') return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8"><main></main>${editorMarkup}
          <script type="module">
            import RefreshRuntime from "/@react-refresh";
            RefreshRuntime.injectIntoGlobalHook(window);
            window.$RefreshReg$ = () => {};
            window.$RefreshSig$ = () => type => type;
            window.__vite_plugin_react_preamble_installed__ = true;
            ${start}
            await import("/tests/${name}.fixture.jsx");
          </script>`,
      });
      return url.startsWith(origin + '/') ? route.continue() : route.abort();
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    // The first page may need a cold Vite transform. Keep the shorter timeout for user actions.
    await page.goto(origin + '/fixture', { timeout: 60000 });
    try { await page.waitForFunction(native => native ? window.fixture : window.openEditor, native, { timeout: 60000 }); }
    catch (error) { throw new Error(errors.join('\n') || error.message, { cause: error }); }
    return page;
  };
}
