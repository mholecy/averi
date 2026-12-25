import type { DeviceAdapter, Platform } from '../adapters/types.js';
import { appIdOf, type AveriConfig } from '../flow/config.js';
import { errorHeadline } from '../util/error-message.js';

/**
 * App health: is the app under test still running, and if not, what the device's logs say about why — the
 * `appAlive:` line (ARCHITECTURE.md §8; docs/adr/0039-ios-liveness-asks-the-hosts-process-list.md, the A29
 * amendment). The device-log excerpt `get_logs` returns is not health, and is its own leaf (run/log-excerpt.ts).
 *
 * Its place is run/ (A24's order, tests/architecture/layering.test.ts): the app to ask about is averi.yaml's
 * (`app.<platform>`, flow/config.ts#appIdOf), above verify/.
 * It is not an assert (verify/), and not a device command (adapters/): it reads the adapter's two answers,
 * `isAppRunning` and `logs`, and words them.
 *
 * The failure policy, one for every caller (A29): **appHealth words every device failure into the line, and catches
 * nothing else.** A question the device cannot answer is `appAlive: unknown`; logs that cannot be read — the read
 * rejecting or throwing before it returns — cost the crash excerpt, never the verdict. So the callers await it bare.
 * What is left to throw is an adapter that breaks its contract (a `platform` that throws on read, a `logs` that
 * resolves to no array), and that is a bug, so it fails the call as any other throw in it does: `ensure_state`,
 * `run_flow` and `assert` reject, a `verify` leg is its `FAILED:` section (the leg's containment of any throw,
 * run/verify.ts).
 */

/** Crash signatures per platform, scanned over recent device logs. */
const CRASH_PATTERNS: Record<Platform, RegExp[]> = {
  android: [/FATAL EXCEPTION/, /ANR in /, /Force finishing activity/, /native crash/i, /SIGSEGV|SIGABRT/],
  ios: [
    /Terminating app due to uncaught exception/,
    /NSInvalidArgumentException|NSRangeException/,
    /EXC_BAD_ACCESS|EXC_CRASH/,
    /abort\(\) called/,
    /Fatal error:/,
  ],
};

/** Crash-related log lines, each with a little trailing context for its stack trace. */
function scanForCrashes(lines: string[], platform: Platform): string[] {
  const patterns = CRASH_PATTERNS[platform];
  const excerpt: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (patterns.some((p) => p.test(lines[i]))) {
      excerpt.push(...lines.slice(i, i + 8));
      i += 7;
    }
  }
  return excerpt;
}

/** What the device said of the app, and the line a reply carries for it. */
export interface AppHealth {
  /** `unknown`: the device could not be asked. `unnamed`: averi.yaml names no app for the adapter's platform. */
  readonly state: 'running' | 'gone' | 'unknown' | 'unnamed';
  /** '' for `unnamed`. */
  readonly line: string;
}

/**
 * The app's state and its health line. When the app died, a crash excerpt
 * from the last 60 s of logs follows, so a run that ended on a blank screen says why. Which replies carry it is the
 * callers' call, and where it sits in them is run/run-reply.ts#legText's; what it does on a failure is this module's
 * (above).
 */
export async function appHealth(adapter: DeviceAdapter, cfg: AveriConfig): Promise<AppHealth> {
  const appId = appIdOf(cfg, adapter.platform);
  if (appId === undefined) return { state: 'unnamed', line: '' };
  let running: boolean;
  try {
    running = await adapter.isAppRunning(appId);
  } catch (e) {
    // The question could not be ASKED — a device under load or unreachable is
    // not a dead app, and saying `false` here sends the caller after a crash
    // that never happened (measured 2026-09-17, finportal b4).
    const why = errorHeadline(e);
    const check = adapter.platform === 'android'
      ? 'check `adb devices` and host load'
      : 'check `xcrun simctl list devices booted` and host load (reboot the simulator if it does not answer)';
    return {
      state: 'unknown',
      line:
        `appAlive: unknown — could not ask the device whether ${appId} runs (${why}); ` +
        `the device is unreachable or under load. NOT evidence that the app died — ${check}, then retry.`,
    };
  }
  if (running) return { state: 'running', line: 'appAlive: true' };
  // Inside a promise, so a read that throws before it returns one costs the excerpt as a rejected one does.
  const lines = await Promise.resolve()
    .then(() => adapter.logs(60))
    .catch(() => [] as string[]);
  const crashes = scanForCrashes(lines, adapter.platform).slice(0, 24);
  return {
    state: 'gone',
    line:
      `appAlive: false — ${appId} is not running!` +
      (crashes.length > 0 ? `\nCrash excerpt:\n${crashes.join('\n')}` : '\n(no crash signature in the last 60s of logs)'),
  };
}
