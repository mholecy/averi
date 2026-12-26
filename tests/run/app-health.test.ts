import { describe, expect, it, vi } from 'vitest';
import type { Platform } from '../../src/adapters/types.js';
import { parseConfig } from '../../src/flow/config.js';
import { appHealth } from '../../src/run/app-health.js';
import { FakeAdapter, node } from '../helpers/fake.js';

const CFG = parseConfig(
  ['app:', '  android: { package: com.example.app }', '  ios: { bundleId: com.example.app }'].join('\n'),
);

const UNNAMED = 'Crash lines from the device log (none says it is com.example.app\'s, may be another process):\n';

function fake(platform: Platform): FakeAdapter {
  const adapter = new FakeAdapter({ s: node({ identifier: 'root' }) }, 's');
  adapter.platform = platform;
  return adapter;
}

describe('appHealth', () => {
  it('reports a live app', async () => {
    expect(await appHealth(fake('android'), CFG)).toEqual({ state: 'running', line: 'appAlive: true' });
  });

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
    expect((await appHealth(dead, CFG)).line).toContain(`${UNNAMED}Terminating app`);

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
      'appAlive: false — com.example.app is not running!\n' + UNNAMED + dead.logLines.slice(1).join('\n'),
    );
  });

  it('takes eight lines from a signature, and at most 24 in all', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = Array.from({ length: 40 }, (_, i) => (i % 10 === 0 ? `FATAL EXCEPTION ${i}` : `context ${i}`));
    const excerpt = (await appHealth(dead, CFG)).line.split(UNNAMED)[1].split('\n');
    expect(excerpt).toHaveLength(24);
    expect(excerpt.slice(0, 9)).toEqual([...dead.logLines.slice(0, 8), 'FATAL EXCEPTION 10']);
  });

  it('a signature inside an earlier one\'s eight lines is not taken twice', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = Array.from({ length: 16 }, (_, i) => (i === 0 || i === 7 ? `FATAL EXCEPTION ${i}` : `context ${i}`));
    const excerpt = (await appHealth(dead, CFG)).line.split(UNNAMED)[1].split('\n');
    expect(excerpt).toEqual(dead.logLines.slice(0, 8));
  });

  it('detects an iOS uncaught exception', async () => {
    const dead = fake('ios');
    dead.appRunning = false;
    dead.logLines = ['all quiet', 'Terminating app due to uncaught exception NSRangeException'];
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\n' + UNNAMED +
        'Terminating app due to uncaught exception NSRangeException',
    );
  });
});

describe('whose crash the excerpt shows', () => {
  const crashOf = (process: string, line = 1) => [
    `E AndroidRuntime: FATAL EXCEPTION: main #${line}`,
    `E AndroidRuntime: Process: ${process}, PID: ${line}`,
    ...Array.from({ length: 6 }, (_, i) => `E AndroidRuntime: \tat frame.${line}.${i}`),
  ];
  const excerptOf = async (logLines: string[]): Promise<string> => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = logLines;
    return (await appHealth(dead, CFG)).line.replace('appAlive: false — com.example.app is not running!\n', '');
  };

  it("the app's own crash alone, though three other processes' would fill the 24 lines before it", async () => {
    const own = crashOf('com.example.app', 4);
    const log = [...crashOf('com.google.android.gms', 1), ...crashOf('com.a', 2), ...crashOf('com.b', 3), ...own];
    expect(await excerptOf(log)).toBe(`Crash excerpt:\n${own.join('\n')}`);
  });

  it("another process's ANR is not said to be the app's", async () => {
    const anr = ['E ActivityManager: ANR in com.google.android.gms', 'E ActivityManager: PID: 812'];
    expect(await excerptOf(anr)).toBe(UNNAMED + anr.join('\n'));
  });

  it.each([
    ['a second process of the app', ['FATAL EXCEPTION: main', 'Process: com.example.app:remote, PID: 1']],
    ['an ANR of the app', ['ANR in com.example.app (com.example.app/.Main)']],
    ['a native crash', ['native crash', 'pid: 1, tid: 2, name: main  >>> com.example.app <<<']],
    ['a mention of the app', ['native crash of com.example.app']],
    ['an activity record of the app', ['Force finishing activity ActivityRecord{1f2 u0 com.example.app/.Main t7}']],
    ['an activity of the app', ['Force finishing activity com.example.app/.Main']],
    ["a crash in the lines of another process's", [...crashOf('com.a').slice(0, 2), 'FATAL EXCEPTION: main', 'Process: com.example.app, PID: 2']],
  ])('%s is the app\'s', async (_, log) => {
    expect(await excerptOf(log)).toBe(`Crash excerpt:\n${log.join('\n')}`);
  });

  it.each([
    ["the app's debug variant, whose stack holds the app's classes", ['FATAL EXCEPTION: main', 'Process: com.example.app.dev, PID: 1', 'at com.example.app.Main.onCreate(Main.kt:42)']],
    ['an ANR of the variant', ['ANR in com.example.app.dev (com.example.app.dev/com.example.app.Main)']],
    ['a stopped activity of the variant', ['Force finishing activity com.example.app.dev/com.example.app.Main']],
    ['a longer id', ['Force finishing activity com.example.apple/.Main']],
    ['an id that ends in the app\'s', ['Force finishing activity org.com.example.app/.Main']],
    ['a mention of a longer id', ['native crash of com.example.apple']],
    ['a mention of an id that ends in it', ['native crash of org.com.example.app']],
  ])('%s is not', async (_, log) => {
    expect(await excerptOf(log)).toBe(UNNAMED + log.join('\n'));
  });
});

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

  it('logs that cannot be read cost the excerpt, never the verdict, and are said unread', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logs = async () => {
      throw new Error('adb: device offline');
    };
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\n' +
        '(could not read the last 60s of logs: adb: device offline; whether it crashed is unknown)',
    );
  });

  it('a log read that throws synchronously is said unread too', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logs = () => {
      throw new Error('adb: device offline');
    };
    expect((await appHealth(dead, CFG)).line).toBe(
      'appAlive: false — com.example.app is not running!\n' +
        '(could not read the last 60s of logs: adb: device offline; whether it crashed is unknown)',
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
