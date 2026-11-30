import { baseName } from './classify-files.ts';
import { parsePatch } from './diff-parser.ts';
import type { Ecosystem, PrInput } from './types.ts';

export interface DepRef {
  ecosystem: Ecosystem;
  name: string;
  file: string;
  line: number;
  text: string;
}

const NPM_RESERVED = new Set([
  'name',
  'version',
  'description',
  'main',
  'module',
  'types',
  'type',
  'license',
  'author',
  'homepage',
  'repository',
  'bugs',
  'private',
  'packagemanager',
  'node',
  'npm',
  'yarn',
  'pnpm',
  'bin',
  'exports',
  'import',
  'require',
  'default',
  'browser',
  'unpkg',
  'jsdelivr',
  'style',
  'sass',
]);
const NPM_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
const NPM_SPEC =
  /^(?:[\^~<>=]*\s*\d|\*$|latest$|next$|workspace:|npm:|git\+|git:|github:|https?:|file:|link:|portal:)/;

const CARGO_RESERVED = new Set([
  'name',
  'version',
  'edition',
  'authors',
  'description',
  'license',
  'repository',
  'homepage',
  'readme',
  'rust-version',
  'documentation',
  'publish',
  'resolver',
  'path',
  'features',
  'default',
  'optional',
]);

/** Extracts dependencies introduced on added lines of recognised manifests. Heuristic, line-based. */
export function extractDependencies(input: PrInput): DepRef[] {
  const out: DepRef[] = [];
  for (const file of input.files) {
    if (!file.patch) continue;
    const name = baseName(file.path).toLowerCase();
    const { added } = parsePatch(file.patch);
    for (const { line, text } of added) {
      const push = (ecosystem: Ecosystem, dep: string) =>
        out.push({ ecosystem, name: dep, file: file.path, line, text });
      if (name === 'package.json') {
        const m = /^\s*"([^"]+)"\s*:\s*"([^"]*)"\s*,?\s*$/.exec(text);
        const key = m?.[1];
        const spec = m?.[2];
        if (
          key &&
          spec !== undefined &&
          !NPM_RESERVED.has(key.toLowerCase()) &&
          NPM_NAME.test(key) &&
          NPM_SPEC.test(spec)
        ) {
          push('npm', spec.startsWith('npm:') ? spec.slice(4).replace(/@[^@/]*$/, '') : key);
        }
      } else if (/^requirements[^/]*\.txt$/.test(name)) {
        const m =
          /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>~!]=?[^#]*)?(?:#.*)?$/.exec(
            text,
          );
        if (m?.[1] && !text.trimStart().startsWith('-') && !text.trimStart().startsWith('#')) {
          push('pypi', m[1].toLowerCase().replace(/_/g, '-'));
        }
      } else if (name === 'pyproject.toml') {
        const m =
          /^\s*"([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>~!;@][^"]*)?"\s*,?\s*$/.exec(
            text,
          );
        const poetry =
          /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"[\^~<>=]*\d[^"]*"|\{[^}]*version)/.exec(text);
        const dep =
          m?.[1] ?? (poetry?.[1] && poetry[1].toLowerCase() !== 'python' ? poetry[1] : undefined);
        if (dep) push('pypi', dep.toLowerCase().replace(/_/g, '-'));
      } else if (name === 'cargo.toml') {
        const m =
          /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"[\^~<>=*]*\d[^"]*"|\{[^}]*(?:version|git)\b)/.exec(text);
        if (m?.[1] && !CARGO_RESERVED.has(m[1])) push('crates', m[1]);
      } else if (name === 'go.mod') {
        const m = /^\s*(?:require\s+)?([A-Za-z0-9][\w.-]*\.[\w.-]+\/[\w./~-]+)\s+v\d/.exec(text);
        if (m?.[1]) push('go', m[1]);
      }
    }
  }
  return out;
}

export function registryKey(ecosystem: Ecosystem, name: string): string {
  return `${ecosystem}:${name}`;
}
