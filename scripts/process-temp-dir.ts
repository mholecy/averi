import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The random part: a killed process leaves its folder behind, and a later process may get its pid. */
export function processTempDir(prefix: string): () => string {
  let dir: string | undefined;
  return () => {
    if (dir === undefined) {
      const made = mkdtempSync(join(tmpdir(), `${prefix}-${process.pid}-`));
      process.once('exit', () => rmSync(made, { recursive: true, force: true }));
      dir = made;
    }
    return dir;
  };
}
