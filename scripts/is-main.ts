import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Real paths on both sides: node resolves symlinks in import.meta.url but not in process.argv[1], so through a symlink
 * a plain comparison is false and the script exits 0 having done nothing.
 */
export function isMain(importMetaUrl: string): boolean {
  const started = process.argv[1];
  if (started === undefined) return false;
  try {
    return realpathSync(started) === realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
}
