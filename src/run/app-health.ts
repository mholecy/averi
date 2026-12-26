import type { DeviceAdapter } from '../adapters/types.js';
import { appIdOf, type AveriConfig } from '../flow/config.js';
import { errorHeadline } from '../util/error-message.js';
import { crashExcerpt } from './crash-excerpt.js';
import { redactedLog, type LogSecrets } from './log-secrets.js';

export interface AppHealth {
  /** `unknown`: the device could not be asked. `unnamed`: averi.yaml names no app for the platform. */
  readonly state: 'running' | 'gone' | 'unknown' | 'unnamed';
  readonly line: string;
}

/**
 * Words every device failure into the line. Any other throw is an adapter breaking its contract and must fail the call.
 * docs/adr/0039
 */
export async function appHealth(
  adapter: DeviceAdapter,
  cfg: AveriConfig,
  readSecrets: () => LogSecrets | Promise<LogSecrets>,
): Promise<AppHealth> {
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
  // Redacted only once it is known whose crash it is: a credential may be a word of the app's id.
  const crash = crashExcerpt(lines, adapter.platform, appId);
  if (crash.lines.length === 0) return { state: 'gone', line: `${gone}\n${crash.heading}` };
  const secrets = await readSecrets();
  const notice = secrets.notRedacted === undefined ? [] : [secrets.notRedacted];
  return { state: 'gone', line: [gone, ...notice, crash.heading, ...redactedLog(crash.lines, secrets)].join('\n') };
}
