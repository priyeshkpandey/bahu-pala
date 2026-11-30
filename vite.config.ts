import { PurgeCSS } from 'purgecss';
import { defineConfig, type Plugin } from 'vite';

/** Production-only: drops every CSS rule whose selector never appears in src/web markup or TS. */
function purgeCss(): Plugin {
  return {
    name: 'bahu-pala:purgecss',
    apply: 'build',
    enforce: 'post',
    async generateBundle(_opts, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type !== 'asset' || !asset.fileName.endsWith('.css')) continue;
        const [res] = await new PurgeCSS().purge({
          content: ['src/web/**/*.html', 'src/web/**/*.ts', 'src/core/**/*.ts'],
          css: [{ raw: String(asset.source) }],
          // Dynamic class names are written as full literals in TS; theme attributes are set at runtime.
          safelist: {
            standard: [/^show$/, /^collapsing$/, /^fade$/, /^active$/, /^collapsed$/, /^toast-/],
            greedy: [/data-bs-theme/],
          },
          // Custom properties are referenced from inline styles set at runtime (e.g. --tblr-green): keep them.
          variables: false,
          keyframes: true,
          fontFace: false,
        });
        if (res) asset.source = res.css;
      }
    },
  };
}

// Public SPA lives in src/web; built output is served by the Hono app from dist/web.
export default defineConfig({
  root: 'src/web',
  publicDir: 'public',
  plugins: [purgeCss()],
  css: { preprocessorOptions: { scss: { loadPaths: ['node_modules'], quietDeps: true } } },
  build: { outDir: '../../dist/web', emptyOutDir: true, target: 'es2022', cssCodeSplit: false },
  server: {
    port: 5180,
    strictPort: true,
    proxy: { '/api': 'http://localhost:8787', '/healthz': 'http://localhost:8787' },
  },
});
