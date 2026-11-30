import { PurgeCSS } from 'purgecss';
import type { Plugin } from 'vite';

/** Production-only: drops every CSS rule whose selector never appears in src/web markup or TS. */
export function purgeCss(
  content: string[] = ['src/web/**/*.html', 'src/web/**/*.ts', 'src/core/**/*.ts'],
): Plugin {
  return {
    name: 'bahu-pala:purgecss',
    apply: 'build',
    enforce: 'post',
    async generateBundle(_opts, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type !== 'asset' || !asset.fileName.endsWith('.css')) continue;
        const [res] = await new PurgeCSS().purge({
          content,
          css: [{ raw: String(asset.source) }],
          // Dynamic class names are written as full literals in TS; theme attributes are set at runtime.
          safelist: {
            standard: [/^show$/, /^collapsing$/, /^fade$/, /^active$/, /^collapsed$/, /^toast-/],
            greedy: [/data-bs-theme/],
          },
          // Custom properties are referenced from inline styles set at runtime: keep them.
          variables: false,
          keyframes: true,
          fontFace: false,
        });
        if (res) asset.source = res.css;
      }
    },
  };
}
