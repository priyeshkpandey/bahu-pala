export interface SecretPattern {
  id: string;
  re: RegExp; // must be global
  /** 'high' patterns have near-zero false-positive rates; they force a Critical finding. */
  confidence: 'high';
  label: string;
}

export const SECRET_PATTERNS: SecretPattern[] = [
  {
    id: 'aws-access-key',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    confidence: 'high',
    label: 'AWS access key id',
  },
  {
    id: 'github-token',
    re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g,
    confidence: 'high',
    label: 'GitHub token',
  },
  {
    id: 'github-pat',
    re: /\bgithub_pat_[A-Za-z0-9_]{50,255}\b/g,
    confidence: 'high',
    label: 'GitHub fine-grained token',
  },
  {
    id: 'slack-token',
    re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    confidence: 'high',
    label: 'Slack token',
  },
  {
    id: 'stripe-live',
    re: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g,
    confidence: 'high',
    label: 'Stripe live key',
  },
  {
    id: 'private-key',
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
    confidence: 'high',
    label: 'Private key block',
  },
  {
    id: 'google-api-key',
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    confidence: 'high',
    label: 'Google API key',
  },
  {
    id: 'anthropic-key',
    re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    confidence: 'high',
    label: 'Anthropic API key',
  },
  {
    id: 'openai-key',
    re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}\b/g,
    confidence: 'high',
    label: 'OpenAI-style API key',
  },
];

/** key/secret/token assignment with a quoted high-entropy value (medium confidence). */
export const GENERIC_SECRET_RE =
  /(?:key|secret|token|passw(?:or)?d|credential)[\w-]*["']?\s*[:=]\s*["']([A-Za-z0-9/+_=-]{20,})["']/gi;

export const PLACEHOLDER_RE =
  /(example|sample|placeholder|changeme|change_me|your[_-]|xxxx|dummy|fake|test|<.*>|\$\{|%\(|process\.env|os\.environ)/i;

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}
