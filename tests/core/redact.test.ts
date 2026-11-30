import { describe, expect, it } from 'vitest';
import { analyzePr } from '../../src/core/analyze.ts';
import { maskSecret, scrub } from '../../src/core/redact.ts';
import { renderMarkdown } from '../../src/core/render-markdown.ts';
import { addPatch, ctx, file, pr } from './helpers.ts';

const AWS = `AKIA${'ABCDEFGHIJKLMNOP'}`;
const GH = `ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`;

describe('redaction', () => {
  it('masks to 4 chars + length', () => {
    expect(maskSecret(AWS)).toBe('AKIA…[20]');
  });
  it('scrubs patterns inside text and clips to 120', () => {
    const s = scrub(`token = "${GH}" ${'x'.repeat(300)}`);
    expect(s).not.toContain(GH);
    expect(s.length).toBeLessThanOrEqual(120);
  });
  it('a full secret never appears in any serialized report or markdown', () => {
    const input = pr([
      file(
        'src/config.ts',
        addPatch([
          `const key = "${AWS}";`,
          `const t = '${GH}';`,
          'const secret = "Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MA==";',
        ]),
      ),
    ]);
    const report = analyzePr(input, ctx());
    const dump = JSON.stringify(report) + renderMarkdown(report, input.meta);
    expect(dump).not.toContain(AWS);
    expect(dump).not.toContain(GH);
    expect(dump).not.toContain('Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MA==');
    expect(report.findings.some((f) => f.checkId === 'C5' && f.severity === 'critical')).toBe(true);
  });
});
