import { defineConfig, type Plugin } from 'vite';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const version = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;

// Android API 24+ and iOS 15.1+ all support WOFF2, and Phevere does not use cyrillic-ext or
// vietnamese UI subsets. Pruning them before Vite resolves CSS asset URLs drops ~390 KiB of
// dead .woff and unused subset .woff2 files without duplicating @font-face unicode-range tables.
function pruneFontsourceCss(): Plugin {
  return {
    name: 'prune-fontsource-css',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?', 1)[0];
      if (!cleanId.endsWith('.css') || !cleanId.includes('@fontsource')) return null;
      const pruned = code
        .replace(/(?:\/\*[^*]*\*\/\s*)?@font-face\s*\{[^}]*(?:cyrillic-ext|vietnamese)[^}]*\}\s*/g, '')
        .replace(/,\s*url\([^)]*\.woff(?:[?#][^)]*)?\)\s*format\(['"]woff['"]\)/g, '');
      return pruned === code ? null : { code: pruned, map: null };
    },
  };
}

export default defineConfig(({ mode }) => ({
  root,
  base: './',
  plugins: [pruneFontsourceCss()],
  define: {
    __PHEVERE_DEV__: JSON.stringify(process.env.NODE_ENV !== 'production'),
    __PHEVERE_VERSION__: JSON.stringify(version),
  },
  resolve: {
    alias: {
      '@phevere/core': path.resolve(root, '../../packages/core/src'),
    },
  },
  optimizeDeps: {
    include: ['sql.js'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: mode === 'development',
  },
  server: {
    port: 5173,
    proxy: {
      '/__pv/etymonline': {
        target: 'https://www.etymonline.com',
        changeOrigin: true,
        secure: true,
        rewrite: (p: string) => p.replace(/^\/__pv\/etymonline/, '') || '/',
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader(
              'User-Agent',
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
            );
            proxyReq.setHeader('Accept-Language', 'en-US,en;q=0.9');
            // The JSON endpoint answers an HTML Accept with an error page.
            if (!proxyReq.path.startsWith('/api/')) proxyReq.setHeader('Accept', 'text/html,application/xhtml+xml');
          });
        },
      },
      // kaikki.org sends no CORS headers; the phone's native HTTP does not need this.
      '/__pv/kaikki': {
        target: 'https://kaikki.org',
        changeOrigin: true,
        secure: true,
        rewrite: (p: string) => p.replace(/^\/__pv\/kaikki/, '') || '/',
      },
      // Neither does api.datamuse.com.
      '/__pv/datamuse': {
        target: 'https://api.datamuse.com',
        changeOrigin: true,
        secure: true,
        rewrite: (p: string) => p.replace(/^\/__pv\/datamuse/, '') || '/',
      },
      '/__pv/youdao': {
        target: 'https://dict.youdao.com',
        changeOrigin: true,
        secure: true,
        rewrite: (p: string) => p.replace(/^\/__pv\/youdao/, '') || '/',
      },
      '/__pv/youdao-http': {
        target: 'http://dict.youdao.com',
        changeOrigin: true,
        rewrite: (p: string) => p.replace(/^\/__pv\/youdao-http/, '') || '/',
      },
    },
  },
}));
