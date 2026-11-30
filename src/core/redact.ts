import { GENERIC_SECRET_RE, SECRET_PATTERNS } from './secret-patterns.ts';

/** First 4 chars + ellipsis + length hint. Never reveals more than 4 chars of a secret. */
export function maskSecret(secret: string): string {
  return `${secret.slice(0, 4)}…[${secret.length}]`;
}

export function clip(text: string, max = 120): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** Masks every known secret pattern (and generic quoted secrets) inside free text, then clips. */
export function scrub(text: string, max = 120): string {
  let out = text;
  for (const p of SECRET_PATTERNS) out = out.replace(p.re, (m) => maskSecret(m));
  out = out.replace(
    new RegExp(GENERIC_SECRET_RE.source, GENERIC_SECRET_RE.flags),
    (whole, value: string) => whole.replace(value, maskSecret(value)),
  );
  return clip(out, max);
}
