import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecError, type ExecFn, type ExecOptions } from '../../src/adapters/exec.js';
import { shownCommand } from '../../src/adapters/failure-text.js';
import { companionHeadline, companionTrouble } from '../../src/adapters/idb-companion.js';
import { runIdb } from '../../src/adapters/idb.js';
import { IdbHelperTimeout, type IdbHelper } from '../../src/adapters/idb-helper.js';
import { errorHeadline } from '../../src/util/error-message.js';

// A229: the idb companion that outlived a reboot, and the registry entry that outlived its companion
// (docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md, amendment A229). The lines are idb's, as measured
// 2026-12-22 on a scratch simulator (iOS 27.0); the sockets' folder is made up.

const UDID = '8AAFA36B-9D69-4E99-B39B-B9330D43A76C';
const INVALIDATED =
  'The dtuhidd connection (com.apple.coredevice.feature.remote.hid.digitizer) has been invalidated; events sent on it would be discarded';
const STALE_TAP = `${INVALIDATED}; releasing the gesture then failed: ${INVALIDATED}\n`;
const socket = (errno: string) => `Failed to connect to companion at address DomainSocketAddress(path='/x/idb/${UDID}_companion.sock'): ${errno}\n`;
const UNLINKED = socket('[Errno 2] No such file or directory');
const REFUSED_SOCKET = socket('[Errno 61] Connection refused');
const HIDDEN = socket('[Errno 1] Operation not permitted');
const REFUSED_TCP =
  "Failed to connect to companion at address TCPAddress(host='localhost', port=11040): Multiple exceptions: " +
  "[Errno 61] Connect call failed ('::1', 11040, 0, 0), [Errno 61] Connect call failed ('127.0.0.1', 11040)\n";
const TCP_NO_HOST = "Failed to connect to companion at address TCPAddress(host='gone', port=1): [Errno 2] No such file or directory\n";

const STALE_LINE =
  "this simulator's idb companion was started before the simulator's last reboot and can no longer send input to it. " +
  `Run this outside a sandboxed shell, then repeat the step: \`pkill -f "[i]db_companion.*${UDID}"; idb disconnect ${UDID}\``;
const BUSY_LINE = "this idb call was not sent: another averi call is reconnecting this simulator's idb companion; look at the screen before repeating the step";
const GONE_LINE = `idb's registry names a companion for this simulator that is gone. Run this, then repeat the step: \`idb disconnect ${UDID}\``;

const TAP = ['ui', 'tap', '1', '2'];
const READ = ['ui', 'describe-all', '--json'];
const DISCONNECT = `disconnect ${UDID}`;
const shown = (args: string[]) => `${args.join(' ')} --udid ${UDID}`;

let savedDeveloperDir: string | undefined;
beforeEach(() => {
  savedDeveloperDir = process.env.DEVELOPER_DIR;
  process.env.DEVELOPER_DIR = '/fake/Developer'; // the Xcode probe answers without exec
});
afterEach(() => {
  if (savedDeveloperDir === undefined) delete process.env.DEVELOPER_DIR;
  else process.env.DEVELOPER_DIR = savedDeveloperDir;
});

/** A CLI answering each idb call in turn: a string is its stderr, exit 1; undefined, success. */
function cli(...answers: (string | undefined | (() => Promise<string | undefined>))[]) {
  const calls: string[] = [];
  const options: (ExecOptions | undefined)[] = [];
  const exec: ExecFn = async (cmd, args, opts) => {
    calls.push(args.join(' '));
    options.push(opts);
    if (answers.length === 0) throw new Error(`an idb call too many: ${args.join(' ')}`);
    const next = answers.shift();
    const stderr = typeof next === 'function' ? await next() : next;
    if (stderr !== undefined) throw new ExecError({ command: shownCommand(cmd, args, opts?.typed), exitCode: 1, stderr });
    return { stdout: Buffer.from('ok'), stderr: '' };
  };
  return { exec, calls, options };
}
/** A helper answering every call with this stderr, exit 1. */
const helperSaying = (stderr: string) =>
  ({ run: () => Promise.resolve({ kind: 'answer', code: 1, stdout: Buffer.alloc(0), stderr }) }) as unknown as IdbHelper;
const failureOf = async (p: Promise<unknown>): Promise<ExecError> => {
  const e = await p.then(() => undefined, (err: unknown) => err);
  expect(e).toBeInstanceOf(ExecError);
  return e as ExecError;
};

describe('companionTrouble — idb\'s own lines', () => {
  it.each([
    ['a gesture on a companion from an earlier boot', STALE_TAP, 'stale'],
    ['a key on it', `${INVALIDATED}\n`, 'stale'],
    ['a socket file that is gone', UNLINKED, 'unlinked'],
    ['a socket nothing listens on', REFUSED_SOCKET, 'refused'],
    ['a TCP companion that is gone', REFUSED_TCP, 'refused'],
    ['after a log line', `2026-12-22 22:51:29,281 [WARNING] - x\n${UNLINKED}`, 'unlinked'],
    ['a socket a sandbox hides: the companion may live', HIDDEN, undefined],
    ['a TCP address with errno 2: no socket file of this host', TCP_NO_HOST, undefined],
    ['the line quoted inside another', `typed: ${UNLINKED}`, undefined],
    ['another failure', 'Failed to capture a screenshot\n', undefined],
    ['nothing', '', undefined],
  ])('%s', (_, stderr, want) => {
    expect(companionTrouble(stderr)).toBe(want);
  });

  it('words each in one line, every command this simulator\'s only', () => {
    expect(companionHeadline('stale', UDID)).toBe(STALE_LINE);
    expect(companionHeadline('unlinked', UDID)).toBe(GONE_LINE);
    expect(companionHeadline('refused', UDID)).toBe(GONE_LINE);
  });
});

describe('runIdb on a companion in trouble', () => {
  it.each([
    ['tap', TAP],
    ['long press', ['ui', 'tap', '1', '2', '--duration', '0.8']],
    ['swipe', ['ui', 'swipe', '1', '2', '3', '4', '--duration', '0.3']],
    ['keys', ['ui', 'key-sequence', '42', '42']],
    ['key', ['ui', 'key', '40']],
    ['button', ['ui', 'button', 'HOME']],
    ['tree read', READ],
    ['screenshot', ['screenshot', '-']],
    ['viewport', ['describe', '--json']],
  ])('a stale one: the cause and remedy on the first line, idb\'s words kept, nothing sent again — %s, CLI and helper', async (_, args) => {
    const c = cli(STALE_TAP);
    const byCli = await failureOf(runIdb(c.exec, UDID, args));
    expect(errorHeadline(byCli)).toBe(STALE_LINE);
    expect(byCli.message).toBe(`${STALE_LINE}\nCommand failed (exit 1): idb ${shown(args)}\n${STALE_TAP.trim()}`);
    expect(byCli).toMatchObject({ exitCode: 1, stderr: STALE_TAP, timedOut: false });
    expect(c.calls).toEqual([shown(args)]);
    if (args[0] === 'describe') return; // the CLI's alone
    const none = cli();
    expect((await failureOf(runIdb(none.exec, UDID, args, { helper: helperSaying(STALE_TAP) }))).message).toBe(byCli.message);
    expect(none.calls).toEqual([]);
  });

  it.each([['a refused socket', REFUSED_SOCKET], ['a TCP companion', REFUSED_TCP]])('%s: said, never cleared or sent again', async (_, stderr) => {
    const c = cli(stderr);
    expect(errorHeadline(await failureOf(runIdb(c.exec, UDID, TAP)))).toBe(GONE_LINE);
    expect(c.calls).toEqual([shown(TAP)]);
  });

  it('a socket a sandbox hides: idb\'s error as it is, nothing cleared', async () => {
    const c = cli(HIDDEN);
    expect((await failureOf(runIdb(c.exec, UDID, TAP))).message).toBe(
      new ExecError({ command: `idb ${shown(TAP)}`, exitCode: 1, stderr: HIDDEN }).message,
    );
    expect(c.calls).toEqual([shown(TAP)]);
  });

  it('a success costs no other call', async () => {
    const c = cli(undefined);
    await runIdb(c.exec, UDID, TAP);
    expect(c.calls).toEqual([shown(TAP)]);
  });

  it('a timeout is never read for its stderr: the call may have been running', async () => {
    const calls: string[] = [];
    const exec: ExecFn = async (cmd, args) => {
      calls.push(args.join(' '));
      throw new ExecError({ command: shownCommand(cmd, args), exitCode: null, stderr: UNLINKED, timedOut: true });
    };
    expect((await failureOf(runIdb(exec, UDID, TAP))).message).toBe(`Command timed out: idb ${shown(TAP)}`);
    expect(calls).toHaveLength(1);
  });
});

describe('runIdb recovers from a registry entry whose socket file is gone', () => {
  it.each([['tap', TAP], ['tree read', READ]])('clears this simulator\'s entry, runs the same argv once more — %s, CLI and helper', async (_, args) => {
    const c = cli(UNLINKED, undefined, undefined);
    expect((await runIdb(c.exec, UDID, args)).stdout.toString()).toBe('ok');
    expect(c.calls).toEqual([shown(args), DISCONNECT, shown(args)]);
    let asked = 0;
    const helper = {
      run: () => Promise.resolve(asked++ === 0 ? { kind: 'answer', code: 1, stdout: Buffer.alloc(0), stderr: UNLINKED } : { kind: 'answer', code: 0, stdout: Buffer.from('ok'), stderr: '' }),
    } as unknown as IdbHelper;
    const clears = cli(undefined);
    await runIdb(clears.exec, UDID, args, { helper });
    expect(clears.calls).toEqual([DISCONNECT]);
    expect(asked).toBe(2);
  });

  it('once: a second such failure is said, not recovered again', async () => {
    const c = cli(UNLINKED, undefined, UNLINKED);
    expect(errorHeadline(await failureOf(runIdb(c.exec, UDID, TAP)))).toBe(GONE_LINE);
    expect(c.calls).toHaveLength(3);
  });

  it('the second run\'s own failure is the answer', async () => {
    const c = cli(UNLINKED, undefined, "Failed to run ['--list', '1']\n");
    expect((await failureOf(runIdb(c.exec, UDID, TAP))).message).toBe(`Command failed (exit 1): idb ${shown(TAP)}\nFailed to run ['--list', '1']`);
  });

  it('an entry that would not clear: nothing is sent again, the first failure is said', async () => {
    const c = cli(UNLINKED, 'Could not disconnect\n');
    const e = await failureOf(runIdb(c.exec, UDID, TAP));
    expect(errorHeadline(e)).toBe(GONE_LINE);
    expect(e.stderr).toBe(UNLINKED);
    expect(c.calls).toEqual([shown(TAP), DISCONNECT]);
  });

  it('keeps a typed text out of every error, and declares it again for the second run', async () => {
    const c = cli(UNLINKED, undefined, UNLINKED);
    const e = await failureOf(runIdb(c.exec, UDID, ['ui', 'text', '--', 'hunter2'], { typed: [3] }));
    expect(`${e.message}\n${e.stack}\n${(e.cause as Error).message}`).not.toContain('hunter2');
    expect(c.options.map((o) => o?.typed)).toEqual([[5], undefined, [5]]);
  });

  it('spends one budget, the caller\'s, over all three calls', async () => {
    const slow = (answer?: string) => () => new Promise<string | undefined>((r) => setTimeout(() => r(answer), 30));
    const c = cli(slow(UNLINKED), slow(), undefined);
    await runIdb(c.exec, UDID, READ, { timeoutMs: 1_000 });
    const [first, clear, second] = c.options.map((o) => o?.timeoutMs ?? NaN);
    expect(first).toBe(1_000);
    expect(clear).toBeLessThanOrEqual(975);
    expect(second).toBeLessThanOrEqual(clear - 25);
    expect(second).toBeGreaterThan(0);
  });

  it('sends nothing again once the budget is spent', async () => {
    const late = () => new Promise<string>((r) => setTimeout(() => r(UNLINKED), 30));
    const atOnce = cli(late);
    expect(errorHeadline(await failureOf(runIdb(atOnce.exec, UDID, TAP, { timeoutMs: 10 })))).toBe(GONE_LINE);
    expect(atOnce.calls).toEqual([shown(TAP)]);
    const afterClear = cli(UNLINKED, () => new Promise<undefined>((r) => setTimeout(() => r(undefined), 30)));
    await failureOf(runIdb(afterClear.exec, UDID, TAP, { timeoutMs: 20 }));
    expect(afterClear.calls).toEqual([shown(TAP), DISCONNECT]);
  });

  it('a second run that times out is a timeout, not repeated', async () => {
    const c = cli(undefined);
    let asked = 0;
    const helper = {
      run: (argv: string[]) =>
        asked++ === 0 ? Promise.resolve({ kind: 'answer', code: 1, stdout: Buffer.alloc(0), stderr: UNLINKED }) : Promise.reject(new IdbHelperTimeout(argv)),
    } as unknown as IdbHelper;
    expect((await failureOf(runIdb(c.exec, UDID, TAP, { helper }))).message).toBe(`Command timed out: idb ${shown(TAP)}`);
    expect(asked).toBe(2);
  });

  /** A host whose registry entry is dead until cleared, each second run held until the test lets it go. */
  function deadHost() {
    const cleared = new Set<string>();
    const calls: string[] = [];
    const held: (() => void)[] = [];
    const exec: ExecFn = async (cmd, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'disconnect') {
        cleared.add(args[1]);
        return { stdout: Buffer.alloc(0), stderr: '' };
      }
      if (!cleared.has(args.at(-1)!)) throw new ExecError({ command: shownCommand(cmd, args), exitCode: 1, stderr: UNLINKED });
      await new Promise<void>((r) => held.push(r));
      return { stdout: Buffer.from('ok'), stderr: '' };
    };
    return { exec, calls, held };
  }
  const settle = () => new Promise((r) => setTimeout(r, 5));

  it('two calls failing together recover once: the second waits out the first\'s second run, which starts the companion', async () => {
    const h = deadHost();
    const both = [runIdb(h.exec, UDID, READ), runIdb(h.exec, UDID, ['screenshot', '-'])];
    await settle();
    expect(h.calls).toEqual([shown(READ), shown(['screenshot', '-']), DISCONNECT, shown(READ)]);
    h.held[0]();
    await settle();
    h.held[1]();
    await Promise.all(both);
    expect(h.calls.filter((c) => c === DISCONNECT)).toHaveLength(1);
    expect(h.calls).toHaveLength(5);
  });

  it('the remedy\'s pattern does not match a shell running that same remedy', () => {
    const pattern = new RegExp(/pkill -f "([^"]+)"/.exec(companionHeadline('stale', UDID))![1]);
    expect(pattern.test(`/opt/homebrew/bin/idb_companion --udid ${UDID} --grpc-domain-sock x`)).toBe(true);
    expect(pattern.test(`zsh -c ${companionHeadline('stale', UDID)}`)).toBe(false);
  });

  it('the wait is within the waiting call\'s own budget, and never advises to cut the fresh companion', async () => {
    const h = deadHost();
    const first = runIdb(h.exec, UDID, READ);
    const second = runIdb(h.exec, UDID, TAP, { timeoutMs: 20 });
    const e = await failureOf(second);
    expect(errorHeadline(e)).toBe(BUSY_LINE);
    expect(e.message).not.toContain('disconnect');
    expect(e.stderr).toBe(UNLINKED);
    expect(h.calls.filter((c) => c === shown(TAP))).toHaveLength(1);
    h.held[0]();
    await first;
  });

  it('a call that starts during a recovery waits it out before its first run, which would start a companion too', async () => {
    const h = deadHost();
    const first = runIdb(h.exec, UDID, READ);
    await settle(); // the entry is cleared, the second run is starting the companion
    const later = runIdb(h.exec, UDID, TAP);
    await settle();
    expect(h.calls).toEqual([shown(READ), DISCONNECT, shown(READ)]);
    h.held[0]();
    await first;
    await settle();
    expect(h.calls).toEqual([shown(READ), DISCONNECT, shown(READ), shown(TAP)]);
    h.held[1]();
    await later;
  });

  it('such a call out of budget sends nothing and says why, no typed text in it; one of another simulator does not wait', async () => {
    const h = deadHost();
    const first = runIdb(h.exec, UDID, READ);
    await settle();
    const e = await runIdb(h.exec, UDID, ['ui', 'text', '--', 'hunter2'], { timeoutMs: 20, typed: [3] }).catch((err: unknown) => err);
    expect(e).not.toBeInstanceOf(ExecError); // no command ran, so none failed or timed out
    expect((e as Error).message).toBe(BUSY_LINE);
    expect(h.calls).toHaveLength(3);
    const free = cli(undefined);
    await runIdb(free.exec, 'A9EC33DE-F20F-40D4-91F3-811203BE809C', TAP);
    expect(free.calls).toHaveLength(1);
    h.held[0]();
    await first;
  });

  it('the budget left after the wait is read once: its last millisecond is the run\'s timeout, never a 0 that reads as none', async () => {
    const h = deadHost();
    const timeouts: (number | undefined)[] = [];
    const first = runIdb(h.exec, UDID, READ);
    await settle();
    let now = 0;
    let step = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += step));
    try {
      const later = runIdb(async (_cmd, _args, opts) => {
        timeouts.push(opts?.timeoutMs);
        return { stdout: Buffer.from('ok'), stderr: '' };
      }, UDID, TAP, { timeoutMs: 1000 });
      now = 998;
      step = 1; // each further read costs the millisecond: the first says 1 is left, a second would say 0
      h.held[0]();
      await first;
      await later;
    } finally {
      clock.mockRestore();
    }
    expect(timeouts).toEqual([1]);
  });

  it('another simulator\'s recovery is its own', async () => {
    const h = deadHost();
    const other = 'A9EC33DE-F20F-40D4-91F3-811203BE809C';
    const both = [runIdb(h.exec, UDID, READ), runIdb(h.exec, other, READ)];
    await settle();
    expect(h.calls.filter((c) => c.startsWith('disconnect'))).toEqual([DISCONNECT, `disconnect ${other}`]);
    h.held.forEach((go) => go());
    await Promise.all(both);
  });
});
