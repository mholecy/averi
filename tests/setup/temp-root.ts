import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * One temporary root per vitest run (A131): the globalSetup points TMPDIR at a fresh folder under the host's temporary
 * folder before any worker starts, so every `os.tmpdir()` of the run — the workers', and the scripts and tools they
 * spawn — lands in it, and its teardown removes it. A test that makes a temporary folder removes it itself; the
 * teardown names what was left and, in the suite's run (vitest.config.ts), fails the run on it. The mutation run
 * (vitest.mutation.config.ts) takes the redirect and the removal without the refusal: a mutant may well skip a removal.
 *
 * The root sits beside the host's own entries and under the same spelling (`/tmp/…` stays `/tmp/…`, not its real
 * path), so a test that compares a path with its resolved form still sees two spellings. A run killed by a signal runs
 * no teardown and leaves its root (`averi-test-run-<random>`).
 */

/**
 * The compiled caches a run shares with the runs before it: kept in the host's temporary folder and linked into the
 * root, so a run neither recompiles them nor leaves them in the root. The OCR probe (scripts/differential/ocr-probe.ts
 * #probeRecognizer: a real `swiftc` build the golden tests ask for), averi's recognizer (src/verify/ocr.ts#VisionOcr),
 * tsx's transform cache (every `node --import tsx` a test spawns) and node's compile cache.
 */
const SHARED = ['averi-ocr-bin', 'averi-golden-ocr-probe', `tsx-${process.geteuid?.() ?? 'user'}`, 'node-compile-cache'];

/**
 * What a run may leave in its root: the shared caches by their fixed names (tsx's `tsx-<user>`), a WDA server's log
 * (src/adapters/wda.ts#WdaServer, `averi-wda-<udid>.log`, one fixed name per device), and the folder the Swift driver
 * leaves behind a compile (`TemporaryDirectory.<random>`: the OCR probe's, when its shared cache is cold).
 */
const ALLOWED: readonly RegExp[] = [
  /^averi-ocr-bin$/,
  /^averi-golden-ocr-probe$/,
  /^averi-wda-.+\.log$/,
  /^tsx-.+$/,
  /^node-compile-cache$/,
  /^TemporaryDirectory\..+$/,
];

/** The entries of a run's root that nothing allows, in the order given: what a test made and did not remove. */
export function leftovers(entries: readonly string[]): string[] {
  return entries.filter((e) => !ALLOWED.some((allowed) => allowed.test(e)));
}

/**
 * The globalSetup itself: makes the root, links the shared caches into it and points TMPDIR at it; the teardown it
 * returns removes the root and puts TMPDIR back, then — when `refuse` — sets the exit code to 1 and throws naming every
 * leftover (vitest prints the throw under "error during close").
 */
export function tempRoot({ refuse }: { refuse: boolean }): () => () => void {
  return () => {
    const host = tmpdir();
    const before = process.env.TMPDIR;
    const root = mkdtempSync(join(host, 'averi-test-run-'));
    for (const name of SHARED) {
      mkdirSync(join(host, name), { recursive: true });
      symlinkSync(join(host, name), join(root, name));
    }
    process.env.TMPDIR = root;
    return () => {
      const left = leftovers(readdirSync(root));
      rmSync(root, { recursive: true, force: true });
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      if (refuse && left.length > 0) {
        // Vitest only logs a teardown's throw ("error during close") and exits 0 on it: the exit code is set here.
        process.exitCode = 1;
        throw new Error(`the run left ${left.length} temporary ${left.length === 1 ? 'entry' : 'entries'} a test made and did not remove (tests/setup/temp-root.ts#leftovers): ${left.join(', ')}`);
      }
    };
  };
}
