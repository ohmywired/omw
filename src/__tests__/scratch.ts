import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../lib/paths.ts';

/** A fresh folder for one test, under the repo's `.private/tmp/`. */
export function scratchDir(prefix: string): string {
  const base = join(ROOT, '.private', 'tmp');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${prefix}-`));
}
