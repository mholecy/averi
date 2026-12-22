import { ExecError, type ExecFn, type ExecResult } from './exec.js';
import { COMPANION_RECONNECTING, companionHeadline, companionTrouble, type CompanionTrouble } from './idb-companion.js';
import { detectXcodeEnv } from './xcode-env.js';

/** One idb call as its recovery sees it: the simulator it is for, and the time it may still take. */
interface CompanionCall {
  exec: ExecFn;
  udid: string;
  /** Whole milliseconds left of the caller's budget, 0 when it is spent. A 0 handed to exec would mean no timeout. */
  left: () => number;
}

/** Runs the call's argv once, within `timeoutMs`, or within the caller's own timeout when none is given. */
type Run = (timeoutMs?: number) => Promise<ExecResult>;

/** What came of recovering a simulator's companion for one failed call. */
type Recovery =
  /** The argv ran once more, and answered. */
  | { kind: 'answered'; result: ExecResult }
  /** The argv ran once more, and failed. */
  | { kind: 'failed'; failure: unknown }
  /** Nothing ran: the budget went while another call's recovery was in flight. */
  | { kind: 'overtaken' }
  /** Nothing ran: the entry would not clear, or the budget went on clearing it. */
  | { kind: 'not-run' };

/**
 * Each simulator's recovery in flight, settled once its second run has: that run is what starts the new companion, and
 * two started at once would each take the other's socket.
 */
const recoveries = new Map<string, Promise<void>>();

/**
 * Runs one idb call and reads a failure for what it says of the simulator's companion (idb-companion.ts;
 * docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md, amendment A229). Only a failure is read, so a
 * success costs nothing. The error then starts with the cause and its remedy; its fields are the failure's own.
 *
 * A registry entry whose socket file is gone (`unlinked`) is recovered from here: the entry is cleared and the same
 * argv runs once more, an input too. That is no repeated tap: fb-idb raises this error while it connects, before the
 * client that would send the event exists (tests/adapters/idb-companion-contract.test.ts holds it to that). No other
 * failure is run again, and averi stops no companion: it did not start it. A call that finds a recovery in flight waits
 * it out before its own run, the first one included; one whose budget goes in that wait throws a plain Error, since no
 * command ran that an ExecError could tell of. `budgetMs`, the caller's timeout, is one budget over all of it.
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

/** The failure and the companion's trouble it tells of, if any. One that did not answer may have been connected: its stderr says nothing certain. */
function companionFailure(e: unknown): { error: ExecError; trouble: CompanionTrouble } | undefined {
  if (!(e instanceof ExecError) || e.didNotAnswer) return undefined;
  const trouble = companionTrouble(e.stderr);
  return trouble === undefined ? undefined : { error: e, trouble };
}

/** The failure as it is thrown: under its cause and remedy when it is the companion's, else as it came. */
function explained(e: unknown, udid: string): unknown {
  const failed = companionFailure(e);
  return failed === undefined ? e : failed.error.withHeadline(companionHeadline(failed.trouble, udid));
}

/** Waits out the simulator's recovery in flight, within the budget, and gives what is left of it, read once. */
async function leftAfterOthers({ udid, left }: CompanionCall): Promise<number> {
  for (let other = recoveries.get(udid); other !== undefined && left() > 0; other = recoveries.get(udid)) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([other, new Promise<void>((r) => (timer = setTimeout(r, left())))]);
    clearTimeout(timer);
  }
  return left();
}

/** Clears the simulator's entry and runs the argv once more, or, behind another call's recovery, only runs it. */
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

/** The second run. It never rejects, so a recovery always settles. */
const runAgain = (run: Run, timeoutMs: number): Promise<Recovery> =>
  run(timeoutMs).then(
    (result) => ({ kind: 'answered', result }),
    (failure: unknown) => ({ kind: 'failed', failure }),
  );

/** `idb disconnect <udid>`: this simulator's registry entry alone, and no process. Whether it was cleared. */
async function clearEntry({ exec, udid, left }: CompanionCall): Promise<boolean> {
  const timeoutMs = left();
  if (timeoutMs === 0) return false;
  try {
    await exec('idb', ['disconnect', udid], { env: await detectXcodeEnv(exec), timeoutMs });
    return true;
  } catch {
    return false; // the call's own failure is the one said
  }
}
