import { defineConfig } from 'vite';
import { purgeCss } from './scripts/vite-purge.ts';

// Public SPA lives in src/web; built output is served by the Hono app from dist/web.
export default defineConfig({
  root: 'src/web',
  publicDir: 'public',
  // The public bundle only needs classes used by the public views (admin classes are scanned separately).
  plugins: [
    purgeCss([
      'src/web/*.html',
      'src/web/*.ts',
      'src/web/views/**/*.ts',
      'src/web/telemetry/**/*.ts',
      'src/core/**/*.ts',
    ]),
  ],
  css: { preprocessorOptions: { scss: { loadPaths: ['node_modules'], quietDeps: true } } },
  build: { outDir: '../../dist/web', emptyOutDir: true, target: 'es2022', cssCodeSplit: false },
  server: {
    port: 5180,
    strictPort: true,
    proxy: { '/api': 'http://localhost:8787', '/health': 'http://localhost:8787' },
  },
});
