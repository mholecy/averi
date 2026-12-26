import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Keeps the host's own spelling (`/tmp/…`, not its real path), so a test that compares a path with its resolved form
 * still sees two.
 */

/** Compiled caches, linked from the host's temporary folder so a run does not rebuild them. */
const SHARED = ['averi-ocr-bin', 'averi-golden-ocr-probe', `tsx-${process.geteuid?.() ?? 'user'}`, 'node-compile-cache'];

/** The Swift driver leaves `TemporaryDirectory.<random>` behind a compile. */
const ALLOWED: readonly RegExp[] = [/^averi-wda-.+\.log$/, /^TemporaryDirectory\..+$/];

export function leftovers(entries: readonly string[]): string[] {
  return entries.filter((e) => !SHARED.includes(e) && !ALLOWED.some((allowed) => allowed.test(e)));
}

export function staleRoots(entries: readonly string[], isAlive: (pid: number) => boolean): string[] {
  return entries.filter((e) => {
    const root = /^averi-test-run-(\d+)-./.exec(e);
    return root !== null && !isAlive(Number(root[1]));
  });
}

/** EPERM: it runs, but this process may not signal it. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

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
        // Vitest only logs a teardown's throw and exits 0 on it.
        process.exitCode = 1;
        throw new Error(`the run left ${left.length} temporary ${left.length === 1 ? 'entry' : 'entries'} a test made and did not remove (tests/setup/temp-root.ts#leftovers): ${left.join(', ')}`);
      }
    };
  };
}
