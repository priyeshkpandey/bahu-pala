import { defineConfig } from 'vite';
import { purgeCss } from './scripts/vite-purge.ts';

// Admin SPA: separate bundle served by the Hono app ONLY to authenticated admins (404 otherwise).
export default defineConfig({
  root: 'src/web/admin',
  base: '/admin/',
  publicDir: '../public',
  plugins: [purgeCss()],
  css: { preprocessorOptions: { scss: { loadPaths: ['node_modules'], quietDeps: true } } },
  build: {
    outDir: '../../../dist/admin',
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: false,
    chunkSizeWarningLimit: 900,
  },
});
