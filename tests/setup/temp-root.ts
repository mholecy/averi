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
 * path), so a test that compares a path with its resolved form still sees two spellings. It is named for the run's
 * process (`averi-test-run-<pid>-<random>`): a run stopped by Ctrl-C or SIGTERM, which vitest ends by exiting, removes
 * it on that exit; one killed outright (a mutation run's SIGKILL) cannot, and the next run's setup removes it once no
 * process holds that pid (staleRoots). A pid the system has given to another process since keeps the root until that
 * process exits too: telling the two apart would need `ps` (a process's start time), which the Claude Code sandbox the
 * suite runs in denies.
 */

/**
 * The compiled caches a run shares with the runs before it: kept in the host's temporary folder and linked into the
 * root, so a run neither recompiles them nor leaves them in the root. The OCR probe
 * (scripts/differential/ocr-probe.ts#probeRecognizer: a real `swiftc` build the golden tests ask for), averi's
 * recognizer (src/verify/ocr.ts#VisionOcr), tsx's transform cache (every `node --import tsx` a test spawns) and node's
 * compile cache.
 */
const SHARED = ['averi-ocr-bin', 'averi-golden-ocr-probe', `tsx-${process.geteuid?.() ?? 'user'}`, 'node-compile-cache'];

/**
 * What a run may leave in its root beside the shared caches (`SHARED`, by their names): a WDA server's log
 * (src/adapters/wda.ts#WdaServer, `averi-wda-<udid>.log`, one fixed name per device), and the folder the Swift driver
 * leaves behind a compile (`TemporaryDirectory.<random>`: the OCR probe's, when its shared cache is cold).
 */
const ALLOWED: readonly RegExp[] = [/^averi-wda-.+\.log$/, /^TemporaryDirectory\..+$/];

/** The entries of a run's root that nothing allows, in the order given: what a test made and did not remove. */
export function leftovers(entries: readonly string[]): string[] {
  return entries.filter((e) => !SHARED.includes(e) && !ALLOWED.some((allowed) => allowed.test(e)));
}

/**
 * The roots among the host temporary folder's `entries` whose run is gone: named `averi-test-run-<pid>-<random>` and
 * `isAlive` false for that pid. Every other entry, a live run's root among them, is kept.
 */
export function staleRoots(entries: readonly string[], isAlive: (pid: number) => boolean): string[] {
  return entries.filter((e) => {
    const root = /^averi-test-run-(\d+)-./.exec(e);
    return root !== null && !isAlive(Number(root[1]));
  });
}

/** Whether `pid` names a running process: signal 0 reaches it, or it is one this process may not signal (EPERM). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The globalSetup itself: removes the roots of runs that are gone (staleRoots), makes this run's root, links the shared
 * caches into it, points TMPDIR at it and removes it on the process's exit; the teardown it returns removes the root
 * and puts TMPDIR back, then — when `refuse` — sets the exit code to 1 and throws naming every leftover (vitest prints
 * the throw under "error during close"). The exit hook only removes: a run that reaches its teardown is judged there.
 */
export function tempRoot({ refuse }: { refuse: boolean }): () => () => void {
  return () => {
    const host = tmpdir();
    const before = process.env.TMPDIR;
    for (const stale of staleRoots(readdirSync(host), isAlive)) rmSync(join(host, stale), { recursive: true, force: true });
    const root = mkdtempSync(join(host, `averi-test-run-${process.pid}-`));
    const remove = () => rmSync(root, { recursive: true, force: true });
    process.once('exit', remove);
    for (const name of SHARED) {
      mkdirSync(join(host, name), { recursive: true });
      symlinkSync(join(host, name), join(root, name));
    }
    process.env.TMPDIR = root;
    return () => {
      const left = leftovers(readdirSync(root));
      remove();
      process.off('exit', remove);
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
