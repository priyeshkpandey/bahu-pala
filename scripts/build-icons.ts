// Generates src/web/icons/sprite.svg from the @tabler/icons actually used. Run: npm run icons
import { readFileSync, writeFileSync } from 'node:fs';

const ICONS = [
  'sun',
  'moon',
  'link',
  'copy',
  'download',
  'external-link',
  'thumb-up',
  'thumb-down',
  'alert-triangle',
  'shield-check',
  'search',
  'file-code',
  'circle-check',
  'info-circle',
  'brand-github',
  'robot',
  'check',
  'list-check',
  'clipboard',
  'git-pull-request',
  'chevron-right',
  'lock-off',
  'refresh',
  'clock-hour-4',
];

const symbols = ICONS.map((name) => {
  const svg = readFileSync(`node_modules/@tabler/icons/icons/outline/${name}.svg`, 'utf8');
  const inner = svg
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>[\s\S]*$/, '')
    .trim();
  return `<symbol id="i-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${inner}</symbol>`;
});
const sprite = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" focusable="false" aria-hidden="true">${symbols.join('')}</svg>\n`;
writeFileSync('src/web/icons/sprite.svg', sprite);
console.log(`sprite.svg: ${ICONS.length} icons, ${sprite.length} bytes`);
