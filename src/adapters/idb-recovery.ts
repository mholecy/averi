import { ExecError, type ExecFn, type ExecResult } from './exec.js';
import { COMPANION_RECONNECTING, companionHeadline, companionTrouble, type CompanionTrouble } from './idb-companion.js';
import { detectXcodeEnv } from './xcode-env.js';

interface CompanionCall {
  exec: ExecFn;
  udid: string;
  /** Whole milliseconds, 0 when spent. Never hand a 0 to exec: it would mean no timeout. */
  left: () => number;
}

type Run = (timeoutMs?: number) => Promise<ExecResult>;

type Recovery =
  | { kind: 'answered'; result: ExecResult }
  | { kind: 'failed'; failure: unknown }
  | { kind: 'overtaken' }
  | { kind: 'not-run' };

/**
 * Settled only once the second run has: that run starts the new companion, and two started at once would each take the
 * other's socket.
 */
const recoveries = new Map<string, Promise<void>>();

/**
 * Running an input again is safe for `unlinked` alone: fb-idb raises that error while it connects, before anything can
 * be sent (ADR 0032, amendment A229).
 */
export async function withCompanionRecovery(exec: ExecFn, udid: string, budgetMs: number, run: Run): Promise<ExecResult> {
  const deadline = performance.now() + budgetMs;
  const call: CompanionCall = { exec, udid, left: () => Math.max(0, Math.floor(deadline - performance.now())) };
  let timeoutMs: number | undefined;
  if (recoveries.has(udid)) {
    timeoutMs = await leftAfterOthers(call);
    if (timeoutMs === 0) throw new Error(COMPANION_RECONNECTING);
  }
  try {
    return await run(timeoutMs);
  } catch (e) {
    const failed = companionFailure(e);
    if (failed?.trouble !== 'unlinked') throw explained(e, udid);
    const recovery = await recover(call, run);
    switch (recovery.kind) {
      case 'answered':
        return recovery.result;
      case 'failed':
        throw explained(recovery.failure, udid);
      case 'overtaken':
        throw failed.error.withHeadline(COMPANION_RECONNECTING);
      case 'not-run':
        throw explained(e, udid);
    }
  }
}

/** A call that did not answer may have been connected, so its stderr proves nothing. */
function companionFailure(e: unknown): { error: ExecError; trouble: CompanionTrouble } | undefined {
  if (!(e instanceof ExecError) || e.didNotAnswer) return undefined;
  const trouble = companionTrouble(e.stderr);
  return trouble === undefined ? undefined : { error: e, trouble };
}

function explained(e: unknown, udid: string): unknown {
  const failed = companionFailure(e);
  return failed === undefined ? e : failed.error.withHeadline(companionHeadline(failed.trouble, udid));
}

async function leftAfterOthers({ udid, left }: CompanionCall): Promise<number> {
  for (let other = recoveries.get(udid); other !== undefined && left() > 0; other = recoveries.get(udid)) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([other, new Promise<void>((r) => (timer = setTimeout(r, left())))]);
    clearTimeout(timer);
  }
  return left();
}

async function recover(call: CompanionCall, run: Run): Promise<Recovery> {
  const { udid } = call;
  if (recoveries.has(udid)) {
    const timeoutMs = await leftAfterOthers(call);
    return timeoutMs === 0 ? { kind: 'overtaken' } : runAgain(run, timeoutMs);
  }
  const recovery = clearEntry(call).then((cleared): Recovery | Promise<Recovery> => {
    const timeoutMs = cleared ? call.left() : 0;
    return timeoutMs === 0 ? { kind: 'not-run' } : runAgain(run, timeoutMs);
  });
  recoveries.set(udid, recovery.then(() => void recoveries.delete(udid)));
  return recovery;
}

/** Never rejects, so that a recovery always settles. */
const runAgain = (run: Run, timeoutMs: number): Promise<Recovery> =>
  run(timeoutMs).then(
    (result) => ({ kind: 'answered', result }),
    (failure: unknown) => ({ kind: 'failed', failure }),
  );

async function clearEntry({ exec, udid, left }: CompanionCall): Promise<boolean> {
  const timeoutMs = left();
  if (timeoutMs === 0) return false;
  try {
    await exec('idb', ['disconnect', udid], { env: await detectXcodeEnv(exec), timeoutMs });
    return true;
  } catch {
    return false;
  }
}
