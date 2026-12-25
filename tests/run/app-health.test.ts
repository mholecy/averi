import { describe, expect, it, vi } from 'vitest';
import type { Platform } from '../../src/adapters/types.js';
import { parseConfig } from '../../src/flow/config.js';
import { appHealth } from '../../src/run/app-health.js';
import { FakeAdapter, node } from '../helpers/fake.js';

/**
 * App health (run/app-health.ts): the `appAlive:` line and the crash scan behind it. What is pinned here is the line
 * itself and its one failure policy — every device failure is worded into the line, and nothing else is caught.
 */

const CFG = parseConfig(
  ['app:', '  android: { package: com.example.app }', '  ios: { bundleId: com.example.app }'].join('\n'),
);

function fake(platform: Platform): FakeAdapter {
  const adapter = new FakeAdapter({ s: node({ identifier: 'root' }) }, 's');
  adapter.platform = platform;
  return adapter;
}

describe('appHealth', () => {
  it('reports a live app', async () => {
    expect(await appHealth(fake('android'), CFG)).toEqual({ state: 'running', line: 'appAlive: true' });
  });

  // Measured 2026-09-17 (finportal, host load avg 28): a timed-out `adb shell pidof`
  // read as `appAlive: false` for an app that was alive on the expected screen.
  it('reports UNKNOWN, never dead, when the device cannot be asked', async () => {
    const loaded = fake('android');
    loaded.isAppRunning = async () => {
      throw new Error('Command timed out: adb -s emulator-5554 shell pidof com.example.app');
    };
    const { state, line: health } = await appHealth(loaded, CFG);
    expect(state).toBe('unknown');
    expect(health).toContain('appAlive: unknown');
    expect(health).toContain('Command timed out');
    expect(health).toContain('NOT evidence that the app died');
    expect(health).not.toContain('appAlive: false');
  });

  it('reports a dead app with a crash excerpt from the logs', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = ['FATAL EXCEPTION: main', 'at com.example.app.Main.onCreate(Main.kt:42)'];

    const { state, line: health } = await appHealth(dead, CFG);
    expect(state).toBe('gone');
    expect(health).toContain('appAlive: false — com.example.app is not running!');
    expect(health).toContain('Crash excerpt:');
    expect(health).toContain('Main.kt:42');
  });

  // A91: a duration, never a start the host clock computed — the device counts it back on its own clock.
  it('reads the last 60 s of logs, asked as a duration, on either platform', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const platform of ['android', 'ios'] as const) {
        for (const now of [0, Date.UTC(2031, 0, 1)]) {
          vi.setSystemTime(now);
          const dead = fake(platform);
          dead.appRunning = false;
          await appHealth(dead, CFG);
          expect(dead.logReads).toEqual([60]);
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so plainly when the app died without a crash signature', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = ['nothing interesting here'];

    expect((await appHealth(dead, CFG)).line).toContain('(no crash signature in the last 60s of logs)');
  });

  it('is silent for a platform the config does not declare', async () => {
    const cfg = parseConfig('app:\n  android: { package: com.example.app }\n');
    expect(await appHealth(fake('ios'), cfg)).toEqual({ state: 'unnamed', line: '' });
  });
});

describe('crash scanning is platform-specific', () => {
  it('an iOS leg matches iOS signatures, not Android ones', async () => {
    const dead = fake('ios');
    dead.appRunning = false;
    dead.logLines = ['Terminating app due to uncaught exception NSRangeException'];
    expect((await appHealth(dead, CFG)).line).toContain('Crash excerpt:');

    // An Android-only signature must NOT be picked up on an iOS leg.
    const other = fake('ios');
    other.appRunning = false;
    other.logLines = ['FATAL EXCEPTION: main'];
    expect((await appHealth(other, CFG)).line).toContain('(no crash signature in the last 60s of logs)');
  });
});

describe('the crash excerpt', () => {
  it('keeps an Android fatal exception with its trailing stack context, and no line before it', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = [
      '07-08 11:00:00.000  1234  1234 I ActivityManager: ok line',
      '07-08 11:00:01.000  5678  5678 E AndroidRuntime: FATAL EXCEPTION: main',
      '07-08 11:00:01.001  5678  5678 E AndroidRuntime: java.lang.NullPointerException',
      '07-08 11:00:01.002  5678  5678 E AndroidRuntime:   at md.bank.app.MainActivity.onCreate',
    ];
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\nCrash excerpt:\n' + dead.logLines.slice(1).join('\n'),
    );
  });

  it('takes eight lines from a signature, and at most 24 in all', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = Array.from({ length: 40 }, (_, i) => (i % 10 === 0 ? `FATAL EXCEPTION ${i}` : `context ${i}`));
    const excerpt = (await appHealth(dead, CFG)).line.split('Crash excerpt:\n')[1].split('\n');
    expect(excerpt).toHaveLength(24);
    expect(excerpt.slice(0, 9)).toEqual([...dead.logLines.slice(0, 8), 'FATAL EXCEPTION 10']);
  });

  it('a signature inside an earlier one\'s eight lines is not taken twice', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = Array.from({ length: 16 }, (_, i) => (i === 0 || i === 7 ? `FATAL EXCEPTION ${i}` : `context ${i}`));
    const excerpt = (await appHealth(dead, CFG)).line.split('Crash excerpt:\n')[1].split('\n');
    expect(excerpt).toEqual(dead.logLines.slice(0, 8));
  });

  it('detects an iOS uncaught exception', async () => {
    const dead = fake('ios');
    dead.appRunning = false;
    dead.logLines = ['all quiet', 'Terminating app due to uncaught exception NSRangeException'];
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\nCrash excerpt:\n' +
        'Terminating app due to uncaught exception NSRangeException',
    );
  });
});

/**
 * The one failure policy (A29): appHealth words every DEVICE failure into the line itself, so a caller needs no catch;
 * what it does not catch is an adapter breaking its contract, which fails the calling command (the callers' own tests
 * pin that).
 */
describe('one failure policy: the device\'s failures are the line\'s, nothing else is caught', () => {
  it('a question the device cannot answer is `unknown`, on either platform, naming the platform\'s check', async () => {
    for (const [platform, check] of [
      ['android', 'check `adb devices` and host load'],
      ['ios', 'check `xcrun simctl list devices booted` and host load (reboot the simulator if it does not answer)'],
    ] as const) {
      const loaded = fake(platform);
      loaded.isAppRunning = async () => {
        throw new Error('Command timed out\nsecond line');
      };
      expect((await appHealth(loaded, CFG)).line).toBe(
        'appAlive: unknown — could not ask the device whether com.example.app runs (Command timed out); ' +
          `the device is unreachable or under load. NOT evidence that the app died — ${check}, then retry.`,
      );
    }
  });

  it('logs that cannot be read cost the excerpt, never the verdict', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logs = async () => {
      throw new Error('adb: device offline');
    };
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\n(no crash signature in the last 60s of logs)',
    );
  });

  // A log read that throws before it returns its promise is a device failure like one that rejects: the call is made
  // inside a promise, so both cost the excerpt alike.
  it('a log read that throws synchronously costs the excerpt too', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logs = () => {
      throw new Error('adb: device offline');
    };
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\n(no crash signature in the last 60s of logs)',
    );
  });

  it('a log read that answers with no array is a broken adapter: thrown, not worded', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logs = async () => null as unknown as string[];
    await expect(appHealth(dead, CFG)).rejects.toThrow(TypeError);
  });

  it('a `platform` that throws on read is a broken adapter: thrown, not worded', async () => {
    const broken = fake('android');
    Object.defineProperty(broken, 'platform', {
      get() {
        throw new Error('adapter gone');
      },
    });
    await expect(appHealth(broken, CFG)).rejects.toThrow('adapter gone');
  });
});
