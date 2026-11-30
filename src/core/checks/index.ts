import type { Check } from '../types.ts';
import { c01Size } from './c01-size.ts';
import { c02Tests } from './c02-tests.ts';
import { c03Weakening } from './c03-weakening.ts';
import { c04Deps } from './c04-deps.ts';
import { c05Secrets } from './c05-secrets.ts';
import { c06Sensitive } from './c06-sensitive.ts';
import { c07Ci } from './c07-ci.ts';
import { c08Patterns } from './c08-patterns.ts';
import { c09Lockfile } from './c09-lockfile.ts';
import { c10Ai } from './c10-ai.ts';
import { c11Hygiene } from './c11-hygiene.ts';
import { c12Noise } from './c12-noise.ts';

export const CHECKS: Check[] = [
  c01Size,
  c02Tests,
  c03Weakening,
  c04Deps,
  c05Secrets,
  c06Sensitive,
  c07Ci,
  c08Patterns,
  c09Lockfile,
  c10Ai,
  c11Hygiene,
  c12Noise,
];
