import { describe, expect, it, vi } from 'vitest';
import type { Platform } from '../../src/adapters/types.js';
import { parseConfig } from '../../src/flow/config.js';
import { appHealth } from '../../src/run/app-health.js';
import { FakeAdapter, node } from '../helpers/fake.js';

const CFG = parseConfig(
  ['app:', '  android: { package: com.example.app }', '  ios: { bundleId: com.example.app }'].join('\n'),
);

const UNNAMED = 'Crash lines from the device log (none says it is com.example.app\'s, may be another process):\n';

const noSecrets = () => ({ values: new Set<string>() });

function fake(platform: Platform): FakeAdapter {
  const adapter = new FakeAdapter({ s: node({ identifier: 'root' }) }, 's');
  adapter.platform = platform;
  return adapter;
}

describe('appHealth', () => {
  it('reports a live app', async () => {
    expect(await appHealth(fake('android'), CFG, noSecrets)).toEqual({ state: 'running', line: 'appAlive: true' });
  });

  it('reports UNKNOWN, never dead, when the device cannot be asked', async () => {
    const loaded = fake('android');
    loaded.isAppRunning = async () => {
      throw new Error('Command timed out: adb -s emulator-5554 shell pidof com.example.app');
    };
    const { state, line: health } = await appHealth(loaded, CFG, noSecrets);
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

    const { state, line: health } = await appHealth(dead, CFG, noSecrets);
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
          await appHealth(dead, CFG, noSecrets);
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

    expect((await appHealth(dead, CFG, noSecrets)).line).toContain('(no crash signature in the last 60s of logs)');
  });

  it('is silent for a platform the config does not declare', async () => {
    const cfg = parseConfig('app:\n  android: { package: com.example.app }\n');
    expect(await appHealth(fake('ios'), cfg, noSecrets)).toEqual({ state: 'unnamed', line: '' });
  });
});

describe('crash scanning is platform-specific', () => {
  it('an iOS leg matches iOS signatures, not Android ones', async () => {
    const dead = fake('ios');
    dead.appRunning = false;
    dead.logLines = ['Terminating app due to uncaught exception NSRangeException'];
    expect((await appHealth(dead, CFG, noSecrets)).line).toContain(`${UNNAMED}Terminating app`);

    const other = fake('ios');
    other.appRunning = false;
    other.logLines = ['FATAL EXCEPTION: main'];
    expect((await appHealth(other, CFG, noSecrets)).line).toContain('(no crash signature in the last 60s of logs)');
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
    expect((await appHealth(dead, CFG, noSecrets)).line).toBe(
      'appAlive: false — com.example.app is not running!\n' + UNNAMED + dead.logLines.slice(1).join('\n'),
    );
  });

  it('takes eight lines from a signature, and at most 24 in all', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = Array.from({ length: 40 }, (_, i) => (i % 10 === 0 ? `FATAL EXCEPTION ${i}` : `context ${i}`));
    const excerpt = (await appHealth(dead, CFG, noSecrets)).line.split(UNNAMED)[1].split('\n');
    expect(excerpt).toHaveLength(24);
    expect(excerpt.slice(0, 9)).toEqual([...dead.logLines.slice(0, 8), 'FATAL EXCEPTION 10']);
  });

  it('a signature inside an earlier one\'s eight lines is not taken twice', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = Array.from({ length: 16 }, (_, i) => (i === 0 || i === 7 ? `FATAL EXCEPTION ${i}` : `context ${i}`));
    const excerpt = (await appHealth(dead, CFG, noSecrets)).line.split(UNNAMED)[1].split('\n');
    expect(excerpt).toEqual(dead.logLines.slice(0, 8));
  });

  it('detects an iOS uncaught exception', async () => {
    const dead = fake('ios');
    dead.appRunning = false;
    dead.logLines = ['all quiet', 'Terminating app due to uncaught exception NSRangeException'];
    expect((await appHealth(dead, CFG, noSecrets)).line).toBe(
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
    return (await appHealth(dead, CFG, noSecrets)).line.replace('appAlive: false — com.example.app is not running!\n', '');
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
    ["the app's code path", ['native crash in /data/app/~~a==/com.example.app-b==/lib/arm64/libbank.so']],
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
    ['an activity record of the variant', ['Force finishing activity ActivityRecord{12ab u0 com.example.app.dev/.MainActivity t7}']],
    ["the variant's code path", ['native crash in /data/app/~~a==/com.example.app.dev-b==/lib/arm64/libbank.so']],
    ["the variant's data path", ['native crash in /data/user/0/com.example.app.dev/files/x.so']],
    ['a mention of a longer id', ['native crash of com.example.apple']],
    ['a mention of an id that ends in it', ['native crash of org.com.example.app']],
  ])('%s is not', async (_, log) => {
    expect(await excerptOf(log)).toBe(UNNAMED + log.join('\n'));
  });
});

describe("the app's own native crash (an Android 14 tombstone)", () => {
  const BANK = parseConfig('app:\n  android: { package: com.example.mobilebank }\n  ios: { bundleId: com.example.mobilebank }\n');
  const at = (pid: number, level: string, tag: string, text: string) => `12-26 15:40:01.123 ${String(pid).padStart(5)} ${String(pid).padStart(5)} ${level} ${tag}: ${text}`;

  const tombstone = (app: string, { pid, dumper }: { pid: number; dumper: number }) => {
    const debug = (text: string) => at(dumper, 'F', 'DEBUG   ', text);
    return {
      libc: [
        at(pid, 'F', 'libc    ', `Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0 in tid ${pid + 20} (RenderThread), pid ${pid} (${app.slice(-15)})`),
        at(dumper, 'I', 'crash_dump64', `obtaining output fd from tombstoned, type: kDebuggerdTombstoneProto`),
        at(612, 'I', 'tombstoned', `received crash request for pid ${pid + 20}`),
        at(dumper, 'I', 'crash_dump64', `performing dump of process ${pid} (target tid = ${pid + 20})`),
        debug('*** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***'),
        debug("Build fingerprint: 'google/sdk_gphone64_arm64/emu64a:14/UE1A.230829.036/10999237:userdebug/dev-keys'"),
        debug("Revision: '0'"),
        debug("ABI: 'arm64'"),
      ],
      header: [
        debug('Timestamp: 2026-12-26 15:40:01.050123456+0100'),
        debug('Process uptime: 12s'),
        debug(`Cmdline: ${app}`),
        debug(`pid: ${pid}, tid: ${pid + 20}, name: RenderThread  >>> ${app} <<<`),
        debug('uid: 10190'),
      ],
      signal: [
        debug('signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0000000000000000'),
        debug('Cause: null pointer dereference'),
        ...[0, 4, 8, 12, 16].map((r) => debug(`    x${r}  0000000000000000  x${r + 1}  0000007b1c2d3e4f  x${r + 2}  0000000000000001  x${r + 3}  0000000000000000`)),
        debug('    lr  0000007a11223344  sp  0000007a55667788  pc  0000007a11223300  pst 0000000060001000'),
      ],
      backtrace: [
        debug('backtrace:'),
        debug(`      #00 pc 0000000000001300  /data/app/~~a==/${app}-b==/lib/arm64/libbank.so (draw+12)`),
        debug('      #01 pc 0000000000057e10  /system/lib64/libhwui.so'),
      ],
    };
  };
  const whole = (t: ReturnType<typeof tombstone>) => [...t.libc, ...t.header, ...t.signal, ...t.backtrace];
  const finishing = (app: string) => at(588, 'W', 'ActivityTaskManager', `  Force finishing activity ${app}/.MainActivity`);
  const healthOf = async (logLines: string[], platform: Platform = 'android') => {
    const dead = fake(platform);
    dead.appRunning = false;
    dead.logLines = logLines;
    return (await appHealth(dead, BANK, noSecrets)).line.replace('appAlive: false — com.example.mobilebank is not running!\n', '');
  };
  const excerpt = (...lines: string[]) => `Crash excerpt:\n${lines.join('\n')}`;
  const hedged = (...lines: string[]) => `Crash excerpt (part of it does not name the app, so may be another's):\n${lines.join('\n')}`;
  const NONE_OWN = "Crash lines from the device log (none says it is com.example.mobilebank's, may be another process):";
  const own = tombstone('com.example.mobilebank', { pid: 9001, dumper: 9050 });

  it('its signal, its registers and the activity finished after it are all shown', async () => {
    const end = finishing('com.example.mobilebank');
    expect(await healthOf([...whole(own), end])).toBe(excerpt(...own.libc, ...own.signal, end));
  });

  it("another process's tombstone in the same minute is left out whole, its unnamed blocks too", async () => {
    const gms = tombstone('com.google.android.gms', { pid: 7001, dumper: 7050 });
    expect(await healthOf([...whole(gms), ...whole(own)])).toBe(excerpt(...own.libc, ...own.signal));
    expect(await healthOf([...whole(gms), finishing('com.example.mobilebank')])).toBe(excerpt(finishing('com.example.mobilebank')));
  });

  it("a tombstone alone is the app's by its pid and by the name libc cut to 15 characters", async () => {
    expect(await healthOf(own.libc)).toBe(excerpt(...own.libc));
    expect(await healthOf([...own.header, ...own.signal])).toBe(excerpt(...own.signal));
  });

  it("the variant's tombstone is not the app's", async () => {
    const dev = tombstone('com.example.mobilebank.dev', { pid: 7001, dumper: 7050 });
    expect(await healthOf(whole(dev))).toBe([NONE_OWN, ...dev.libc, ...dev.signal].join('\n'));
  });

  it('a block that names no process stays beside the app\'s own, in the order of the log, and never crowds it out', async () => {
    const unnamed = Array.from({ length: 32 }, (_, i) => at(5000 + i, 'F', 'libc    ', i % 8 === 0 ? 'Fatal signal 6 (SIGABRT), code -1' : `line ${i}`));
    const end = finishing('com.example.mobilebank');
    expect(await healthOf([...unnamed.slice(0, 8), end])).toBe(hedged(...unnamed.slice(0, 8), end));
    expect(await healthOf([...unnamed, end])).toBe(hedged(...unnamed.slice(0, 23), end));
  });

  it.each([
    ['its command line', [at(7050, 'F', 'DEBUG   ', 'native crash'), at(7050, 'F', 'DEBUG   ', 'Cmdline: com.other.app')]],
    ['its activity record', [at(588, 'W', 'ActivityTaskManager', 'Force finishing activity ActivityRecord{12ab u0 com.other.app/.Main t7}')]],
  ])("a block that names another process by %s is left out beside the app's own", async (_, other) => {
    const end = finishing('com.example.mobilebank');
    expect(await healthOf([end, ...Array.from({ length: 7 }, (_, i) => at(1, 'I', 'x', `${i}`)), ...other])).not.toContain('com.other.app');
  });

  it("another process's line that falls among an unnamed block's does not make it that process's", async () => {
    const mixed = [at(5000, 'F', 'libc    ', 'Fatal signal 6 (SIGABRT), code -1'), at(7050, 'F', 'DEBUG   ', 'Cmdline: com.other.app'), ...Array.from({ length: 6 }, (_, i) => at(5000, 'I', 'x', `${i}`))];
    const end = finishing('com.example.mobilebank');
    expect(await healthOf([...mixed, end])).toBe(hedged(...mixed, end));
  });

  it("with none the app's, an unnamed block goes before those of another process", async () => {
    const others = [1, 2, 3].flatMap((n) => Array.from({ length: 8 }, (_, i) => at(n, 'E', 'AndroidRuntime', i === 0 ? 'FATAL EXCEPTION: main' : i === 1 ? `Process: com.other.app${n}, PID: ${n}` : `frame ${i}`)));
    const unnamed = at(5000, 'F', 'libc    ', 'Fatal signal 6 (SIGABRT), code -1');
    expect(await healthOf([...others, unnamed])).toBe([NONE_OWN, ...others.slice(0, 23), unnamed].join('\n'));
  });

  it("iOS: the app's own exception, named by its executable alone, stays beside a line that names the bundle id", async () => {
    const line = (text: string) => `2026-12-26 15:40:01.123 E  MobileBank[9001:1a2b] ${text}`;
    const exception = [line("*** Terminating app due to uncaught exception 'NSRangeException', reason: 'index 3 beyond bounds'"), ...Array.from({ length: 7 }, (_, i) => line(`${i} CoreFoundation frame`))];
    const named = '2026-12-26 15:40:01.200 Df SpringBoard[55:9] com.example.mobilebank: EXC_CRASH (SIGABRT)';
    expect(await healthOf([...exception, named], 'ios')).toBe(hedged(...exception, named));
  });

  it.each([
    ['com.other.app', 'another'],
    ['com.bank', 'another'],
    ['mple.mobilebank', 'app'],
    ['mobilebank:push', 'unnamed'],
    ['obilebank2:push', 'another'],
  ])("a Fatal signal of %s with no tombstone, beside the app's own line, is %s's", async (name, whose) => {
    const signal = at(7001, 'F', 'libc    ', `Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR) in tid 7001 (main), pid 7001 (${name})`);
    const pad = Array.from({ length: 7 }, (_, i) => at(1, 'I', 'x', `${i}`));
    const end = finishing('com.example.mobilebank');
    const shown = { app: excerpt(signal, ...pad, end), unnamed: hedged(signal, ...pad, end), another: excerpt(end) };
    expect(await healthOf([signal, ...pad, end])).toBe(shown[whose as keyof typeof shown]);
  });

  it('no unnamed line is spoken of where the app\'s own fill the excerpt', async () => {
    const ownBlock = (n: number) => Array.from({ length: 8 }, (_, i) => at(9001, 'E', 'AndroidRuntime', i === 0 ? 'FATAL EXCEPTION: main' : i === 1 ? 'Process: com.example.mobilebank, PID: 9001' : `frame ${n}.${i}`));
    const unnamed = at(5000, 'F', 'libc    ', 'Fatal signal 6 (SIGABRT), code -1');
    const three = [1, 2, 3].flatMap(ownBlock);
    expect(await healthOf([...three, unnamed])).toBe(excerpt(...three));
  });

  it("iOS: a mention of the variant's bundle id is not the app's", async () => {
    const dev = '2026-12-26 15:40:01.200 Df SpringBoard[55:9] com.example.mobilebank.dev: EXC_CRASH (SIGABRT)';
    expect(await healthOf([dev], 'ios')).toBe(`${NONE_OWN}\n${dev}`);
    const sentence = '2026-12-26 15:40:01.200 Df SpringBoard[55:9] EXC_CRASH (SIGABRT) in com.example.mobilebank.';
    expect(await healthOf([sentence], 'ios')).toBe(excerpt(sentence));
  });
});

describe('the secrets in a crash excerpt', () => {
  const LOG = [
    '12-26 09:14:04.000  8123  8123 E AndroidRuntime: FATAL EXCEPTION: main',
    '12-26 09:14:04.000  8123  8123 E AndroidRuntime: Process: com.example.app, PID: 8123',
    '12-26 09:14:04.000  8123  8123 E AndroidRuntime: java.lang.IllegalStateException: login refused for example/Zlat0-Klas9',
  ];
  const crashed = () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logLines = LOG;
    return dead;
  };

  it("are ***, and the crash stays the app's though a credential is a word of its id", async () => {
    const { line } = await appHealth(crashed(), CFG, () => ({ values: new Set(['example', 'Zlat0-Klas9']) }));
    expect(line).toBe(
      [
        'appAlive: false — com.example.app is not running!',
        'Crash excerpt:',
        LOG[0],
        '12-26 09:14:04.000  8123  8123 E AndroidRuntime: Process: com.***.app, PID: 8123',
        '12-26 09:14:04.000  8123  8123 E AndroidRuntime: java.lang.IllegalStateException: login refused for ***/***',
      ].join('\n'),
    );
  });

  it('are said to be shown as logged when the credentials could not be read', async () => {
    const { line } = await appHealth(crashed(), CFG, () => ({ unread: 'Cannot read /p/.env.averi: EACCES' }));
    expect(line).toBe(
      [
        'appAlive: false — com.example.app is not running!',
        '[not redacted: the configured credentials could not be read (Cannot read /p/.env.averi: EACCES), so these lines may show them]',
        'Crash excerpt:',
        ...LOG,
      ].join('\n'),
    );
  });

  it('are not asked for where no log line is shown', async () => {
    const dead = crashed();
    dead.logLines = ['all quiet'];
    const readSecrets = vi.fn(noSecrets);
    expect((await appHealth(dead, CFG, readSecrets)).line).toContain('(no crash signature in the last 60s of logs)');
    expect(readSecrets).not.toHaveBeenCalled();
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
      expect((await appHealth(loaded, CFG, noSecrets)).line).toBe(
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
    expect((await appHealth(dead, CFG, noSecrets)).line).toBe(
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
    expect((await appHealth(dead, CFG, noSecrets)).line).toBe(
      'appAlive: false — com.example.app is not running!\n' +
        '(could not read the last 60s of logs: adb: device offline; whether it crashed is unknown)',
    );
  });

  it('a log read that answers with no array is a broken adapter: thrown, not worded', async () => {
    const dead = fake('android');
    dead.appRunning = false;
    dead.logs = async () => null as unknown as string[];
    await expect(appHealth(dead, CFG, noSecrets)).rejects.toThrow(TypeError);
  });

  it('a `platform` that throws on read is a broken adapter: thrown, not worded', async () => {
    const broken = fake('android');
    Object.defineProperty(broken, 'platform', {
      get() {
        throw new Error('adapter gone');
      },
    });
    await expect(appHealth(broken, CFG, noSecrets)).rejects.toThrow('adapter gone');
  });
});
