import { defineConfig } from 'vite';

// Public SPA lives in src/web; built output is served by the Hono app from dist/web.
export default defineConfig({
  root: 'src/web',
  build: { outDir: '../../dist/web', emptyOutDir: true, target: 'es2022' },
  server: {
    port: 5180,
    strictPort: true,
    proxy: { '/api': 'http://localhost:8787', '/healthz': 'http://localhost:8787' },
  },
});
