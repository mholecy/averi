import type { ChildProcess } from 'node:child_process';

// Under load a kill can be refused with EPERM, and a child left with open pipes keeps the vitest worker alive.

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(ok: () => boolean, ms = 6000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (ok()) return true;
  return ok();
}

export async function killHard(target: number): Promise<void> {
  for (let i = 0; i < 4; i++) {
    try {
      process.kill(target, 'SIGKILL');
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EPERM') return;
      await sleep(50);
    }
  }
}

export async function endChildren(children: readonly ChildProcess[], pids: readonly number[]): Promise<void> {
  for (const c of children) {
    for (const stream of [c.stdin, c.stdout, c.stderr]) stream?.destroy();
    c.unref();
  }
  const targets = [...children.flatMap((c) => (c.pid === undefined ? [] : [-c.pid, c.pid])), ...pids];
  for (const t of targets) await killHard(t);
}
