import type { DeviceAdapter, Platform } from '../adapters/types.js';
import { appIdOf, type AveriConfig } from '../flow/config.js';
import { errorHeadline } from '../util/error-message.js';
import { escapeRegExp } from '../util/regex.js';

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

function crashBlocks(lines: string[], platform: Platform): string[][] {
  const patterns = CRASH_PATTERNS[platform];
  const blocks: string[][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (patterns.some((p) => p.test(lines[i]))) {
      blocks.push(lines.slice(i, i + 8));
      i += 7;
    }
  }
  return blocks;
}

const CRASHED_PROCESS = /(?:\bProcess: |\bANR in |>>> |\bForce finishing activity (?:\d+ )?)([\w-]+(?:\.[\w-]+)+)/;

/** The process a block names decides: the stack of a variant (`….dev`) holds the same classes. */
function isCrashOf(appId: string, block: string[]): boolean {
  const processes = block.flatMap((line) => CRASHED_PROCESS.exec(line)?.[1] ?? []);
  if (processes.length > 0) return processes.includes(appId);
  const mention = new RegExp(`(?<![\\w.-])${escapeRegExp(appId)}(?![\\w-])`);
  return block.some((line) => mention.test(line));
}

const EXCERPT_LINES = 24;

function crashExcerpt(lines: string[], platform: Platform, appId: string): string {
  const blocks = crashBlocks(lines, platform);
  if (blocks.length === 0) return '(no crash signature in the last 60s of logs)';
  const own = blocks.filter((block) => isCrashOf(appId, block));
  const head = own.length > 0 ? 'Crash excerpt:' : `Crash lines from the device log (none says it is ${appId}'s, may be another process):`;
  return [head, ...(own.length > 0 ? own : blocks).flat().slice(0, EXCERPT_LINES)].join('\n');
}

export interface AppHealth {
  /** `unknown`: the device could not be asked. `unnamed`: averi.yaml names no app for the platform. */
  readonly state: 'running' | 'gone' | 'unknown' | 'unnamed';
  readonly line: string;
}

/**
 * Words every device failure into the line. Any other throw is an adapter breaking its contract and must fail the call.
 * docs/adr/0039
 */
export async function appHealth(adapter: DeviceAdapter, cfg: AveriConfig): Promise<AppHealth> {
  const appId = appIdOf(cfg, adapter.platform);
  if (appId === undefined) return { state: 'unnamed', line: '' };
  let running: boolean;
  try {
    running = await adapter.isAppRunning(appId);
  } catch (e) {
    // A device under load or unreachable is not a dead app: `false` would send the caller after a crash that never
    // happened.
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
  const gone = `appAlive: false — ${appId} is not running!`;
  let lines: string[];
  try {
    lines = await adapter.logs(60);
  } catch (e) {
    return {
      state: 'gone',
      line: `${gone}\n(could not read the last 60s of logs: ${errorHeadline(e)}; whether it crashed is unknown)`,
    };
  }
  return { state: 'gone', line: `${gone}\n${crashExcerpt(lines, adapter.platform, appId)}` };
}
