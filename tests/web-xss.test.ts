import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('frontend XSS guard', () => {
  it('no view or helper assigns HTML (untrusted strings only reach the DOM via textContent)', () => {
    const files = [
      ...readdirSync('src/web/views').map((f) => join('src/web/views', f)),
      'src/web/dom.ts',
      'src/web/toast.ts',
      'src/web/api.ts',
    ];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write|dangerouslySet/,
      );
    }
  });
});
