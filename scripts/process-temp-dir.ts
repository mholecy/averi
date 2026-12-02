import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A folder of this process's own in the temporary folder, `<prefix>-<pid>-<random>` (the random part, so that two
 * processes with one pid — in two containers over one temporary folder, or one after another that was killed — never
 * share a folder, nor remove each other's): made by the first call of the function returned, which registers its
 * removal on the process's exit; every later call answers the same path. Nothing is made until a caller asks, so a
 * process that never writes there leaves nothing (scripts/truth/live.ts's `--rejudge`, a test that imports the module
 * and never replays). A process killed by a signal skips its exit handlers and leaves the folder.
 */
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
