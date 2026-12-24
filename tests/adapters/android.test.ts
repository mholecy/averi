import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { PNG as Pngjs } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_DRAG_MS } from '../../src/interact/swipe.js';
import { tapElement } from '../../src/interact/tap.js';
import { launchText } from '../../src/mcp/tool-text.js';
import { worded } from '../helpers/app-holder.js';
import { AndroidAdapter, LOGS_MAX_BACK_SECONDS } from '../../src/adapters/android.js';
import { ExecError, type ExecFn, type ExecResult } from '../../src/adapters/exec.js';
import { execErrorLikeExec, typingExecError } from '../helpers/exec-error.js';
import { GBOARD, GBOARD_PANEL, GBOARD_STRIP, INPUT_SHOWN_LINE, UIAUTOMATOR_XML, drawnOverStrip } from '../helpers/android-dumps.js';
import { type DeviceAdapter } from '../../src/adapters/types.js';
import { decodePng } from '../../src/verify/png.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { NO_EYES } from '../helpers/eyes.js';

// The one sleep owner (util/sleep.ts) is recorded, not waited on (tests/helpers/sleep-recorder.ts): the adapter's
// pacing, its settles and the null-root retry are pinned as the delay sequence, and cost no wall clock (T1).
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  resetSleeps();
});

/** Fake exec that records calls and replays canned responses by command prefix. */
function fakeExec(responses: Record<string, string | Buffer>) {
  const calls: string[] = [];
  const fn: ExecFn = async (cmd, args): Promise<ExecResult> => {
    const full = [cmd, ...args].join(' ');
    calls.push(full);
    for (const [prefix, out] of Object.entries(responses)) {
      if (full.startsWith(prefix)) {
        return { stdout: Buffer.isBuffer(out) ? out : Buffer.from(out), stderr: '' };
      }
    }
    return { stdout: Buffer.alloc(0), stderr: '' };
  };
  return { fn, calls };
}

describe('AndroidAdapter interactions', () => {
  it('drags at 0.45 screens a second (types.ts#dragSpeed, 2026-10-09): the duration a caller passes reaches `input swipe`; none passed is interact/swipe.ts#MIN_DRAG_MS', async () => {
    const { fn, calls } = fakeExec({});
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    expect(adapter.dragSpeed).toBe(0.45);
    await adapter.swipe({ x: 540, y: 1871 }, { x: 540, y: 1021 }, 851);
    await adapter.swipe({ x: 540, y: 1776 }, { x: 540, y: 444 });
    expect(calls.filter((c) => c.includes('input swipe'))).toEqual([
      'adb -s emulator-5554 shell input swipe 540 1871 540 1021 851',
      `adb -s emulator-5554 shell input swipe 540 1776 540 444 ${MIN_DRAG_MS}`,
    ]);
  });

  it('its tree read waits for the screen at rest (types.ts#treeReadSettles, ADR 0021 decision 7): uiautomator dump snapshots only after 1 s with no accessibility event, so the read after a stroke is the settled read', () => {
    const adapter: DeviceAdapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fakeExec({}).fn });
    expect(adapter.treeReadSettles).toBe(true);
  });

  it('sets no settle cadence (types.ts#settleCadenceMs, ADR 0040): a 2.2–2.5 s dump makes the pause the 150 ms floor at any cadence, so it settles at the default', () => {
    const adapter: DeviceAdapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fakeExec({}).fn });
    expect(adapter.settleCadenceMs).toBeUndefined();
  });

  it('uiTree strips the trailing uiautomator status line', async () => {
    const { fn } = fakeExec({ 'adb -s emulator-5554 exec-out uiautomator': UIAUTOMATOR_XML });
    const tree = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree();
    expect(tree.children).toHaveLength(3);
  });

  // A114: the dump was read up to the LAST `>` of the whole output, so text after the root's close tag that held a tag
  // was parsed with it — a second `<hierarchy>` there made the parser's root an array and threw "contained no nodes".
  it('uiTree reads the dump up to its root\'s close tag: later text holding a tag is not read', async () => {
    const { fn } = fakeExec({ 'adb -s emulator-5554 exec-out uiautomator': `${UIAUTOMATOR_XML}\n<hierarchy rotation="0"></hierarchy>\n` });
    const tree = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree();
    expect(tree.children).toHaveLength(3);
  });

  // A121: a dump cut short before its root's close tag is no dump. Read up to its last `>`, this one parsed as a tree of
  // one child where the screen has three — its lost tail read as a screen without those nodes.
  describe('a dump cut short before its `</hierarchy>` is refused, never read as a smaller tree', () => {
    /** The UIAUTOMATOR_XML dump lost after its first child's subtree: the username field and "Log in" never arrived. */
    const CUT = UIAUTOMATOR_XML.slice(0, UIAUTOMATOR_XML.indexOf('<node index="1" text="user@bank.md"'));
    /** Scripted exec: uiautomator answers in order (the last one repeats); get-state answers `state`. */
    function scripted(dumps: string[], state = 'device') {
      const calls: string[] = [];
      let i = 0;
      const fn: ExecFn = async (cmd, args): Promise<ExecResult> => {
        const full = [cmd, ...args].join(' ');
        calls.push(full);
        if (full.includes('uiautomator dump')) return { stdout: Buffer.from(dumps[Math.min(i++, dumps.length - 1)]), stderr: '' };
        if (full.endsWith('get-state')) return { stdout: Buffer.from(`${state}\n`), stderr: '' };
        return { stdout: Buffer.alloc(0), stderr: '' };
      };
      return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }), calls };
    }
    const dumps = (calls: string[]) => calls.filter((c) => c.includes('uiautomator dump')).length;

    it('a one-shot read (`settle`) dumps again at once — no sleep, no get-state — and reads the whole tree', async () => {
      const { adapter, calls } = scripted([CUT, UIAUTOMATOR_XML]);
      const tree = await adapter.uiTree({ settle: true });
      expect(tree.children).toHaveLength(3);
      expect(dumps(calls)).toBe(2);
      expect(calls.some((c) => c.endsWith('get-state'))).toBe(false);
      expect(sleeps).toEqual([]);
    });

    it('cut twice under `settle`: diagnosed through get-state, the whole sentence, after two dumps and no sleep', async () => {
      const { adapter, calls } = scripted([CUT]);
      const err = await adapter.uiTree({ settle: true }).then(() => undefined, (e: Error) => e);
      expect(err?.message).toBe(
        'uiautomator dump was cut short: no </hierarchy> (read twice) — adb get-state says "device", so the dump died on ' +
          'the guest before it finished (hung or memory-pressured emulator) or its output was lost on the way. Re-check ' +
          '`adb devices` and retry; if it repeats, the emulator, not the app, needs attention.',
      );
      expect(dumps(calls)).toBe(2);
      expect(calls.at(-1)).toBe('adb -s emulator-5554 get-state');
      expect(sleeps).toEqual([]);
    });

    it('a poller (no `settle`): one dump, no hidden retry, the throw its miss', async () => {
      const { adapter, calls } = scripted([CUT]);
      await expect(adapter.uiTree()).rejects.toThrow(/^uiautomator dump was cut short: no <\/hierarchy> \(read once\) — adb get-state says "device"/);
      expect(dumps(calls)).toBe(1);
    });

    it('on an unreachable device the device leads, the cut kept as evidence', async () => {
      const { adapter } = scripted([CUT], 'offline');
      await expect(adapter.uiTree()).rejects.toThrow(
        /^device emulator-5554 is not reachable: adb get-state says "offline" — .*\(uiautomator dump was cut short: no <\/hierarchy>\)$/s,
      );
    });

    // The text after the last `>` opens a tag it never finishes, so the last-`>` read would have parsed the whole tree.
    it('cut at its root\'s close tag, whatever follows: refused as well', async () => {
      const cutAtRoot = `${UIAUTOMATOR_XML.slice(0, UIAUTOMATOR_XML.indexOf('</hierarchy>'))}Killed <hierarchy rotation="0"`;
      await expect(scripted([cutAtRoot]).adapter.uiTree()).rejects.toThrow(/^uiautomator dump was cut short/);
    });

    it('a null root node, then a cut, under `settle`: one retry in all — the cut is the diagnosis', async () => {
      const { adapter, calls } = scripted(['ERROR: null root node returned by UiTestAutomationBridge.', CUT]);
      await expect(adapter.uiTree({ settle: true })).rejects.toThrow(/^uiautomator dump was cut short: no <\/hierarchy> \(read twice\)/);
      expect(dumps(calls)).toBe(2);
      expect(sleeps).toEqual([1_000]);
    });

    it('a cut, then a null root node, under `settle`: one retry in all — settling, read twice, the first cut short', async () => {
      const { adapter, calls } = scripted([CUT, 'ERROR: null root node returned by UiTestAutomationBridge.']);
      await expect(adapter.uiTree({ settle: true })).rejects.toThrow(/is still settling: .*\(cold launch or animation; read twice, the first dump cut short\)/s);
      expect(dumps(calls)).toBe(2);
      expect(sleeps).toEqual([]);
    });
  });

  // Measured 2026-09-17 (mp-native run 5): an emulator dying underneath answered
  // `Killed`, then `` (empty), while adb exited 0 — the message named uiautomator
  // and three calls went at the tool before `adb` said `device offline`.
  describe('uiTree with no XML names the DEVICE state, not the automation tool', () => {
    /** Scripted exec: uiautomator answers in order; get-state is a value or a thrown ExecError. */
    function scripted(dumps: string[], getState: string | ExecError) {
      const calls: string[] = [];
      let i = 0;
      const fn: ExecFn = async (cmd, args): Promise<ExecResult> => {
        const full = [cmd, ...args].join(' ');
        calls.push(full);
        if (full.includes('uiautomator dump')) {
          return { stdout: Buffer.from(dumps[Math.min(i++, dumps.length - 1)]), stderr: '' };
        }
        if (full.endsWith('get-state')) {
          if (getState instanceof ExecError) throw getState;
          return { stdout: Buffer.from(`${getState}\n`), stderr: '' };
        }
        return { stdout: Buffer.alloc(0), stderr: '' };
      };
      return { fn, calls };
    }
    const offline = new ExecError({ command: 'adb -s emulator-5554 get-state', exitCode: 1, stderr: 'error: device offline\n' });

    it('offline device: leads with adb get-state, keeps the dump text as evidence', async () => {
      const { fn, calls } = scripted(['Killed'], offline);
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /device emulator-5554 is not reachable: adb get-state says "device offline".*uiautomator dump returned no XML: Killed/s,
      );
      expect(calls.filter((c) => c.includes('uiautomator dump'))).toHaveLength(1); // no retry on Killed
      expect(calls.at(-1)).toBe('adb -s emulator-5554 get-state');
    });

    it('offline device: the whole sentence, byte for byte', async () => {
      const { fn } = scripted(['Killed'], offline);
      const err = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree().then(() => undefined, (e: unknown) => e as Error);
      expect(err?.message).toBe(
        'device emulator-5554 is not reachable: adb get-state says "device offline" — recover the device (wait for ' +
          '`adb devices` to read `device`; `adb kill-server && adb start-server` if it does not) before reading its tree. ' +
          'Not an averi or uiautomator fault. (uiautomator dump returned no XML: Killed)',
      );
    });

    it('empty dump on an offline device is the same diagnosis', async () => {
      const { fn } = scripted([''], offline);
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /is not reachable: adb get-state says "device offline"/,
      );
    });

    it('null root node with settle: retries once, then succeeds silently', async () => {
      const { fn, calls } = scripted(
        ['ERROR: null root node returned by UiTestAutomationBridge.', UIAUTOMATOR_XML],
        'device',
      );
      const tree = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree({ settle: true });
      expect(tree.children).toHaveLength(3);
      expect(calls.filter((c) => c.includes('uiautomator dump'))).toHaveLength(2);
      expect(calls.some((c) => c.endsWith('get-state'))).toBe(false);
      expect(sleeps).toEqual([1_000]); // the one retry, after 1 s
    });

    it('null root node twice on a reachable device with settle: classified as settling', async () => {
      const { fn, calls } = scripted(['ERROR: null root node returned by UiTestAutomationBridge.'], 'device');
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree({ settle: true })).rejects.toThrow(
        /device emulator-5554 is still settling.*retried once after 1 s\)/s,
      );
      expect(calls.filter((c) => c.includes('uiautomator dump'))).toHaveLength(2);
      expect(sleeps).toEqual([1_000]);
    });

    it('null root node WITHOUT settle (a poller): one dump, no hidden retry, still classified', async () => {
      const { fn, calls } = scripted(['ERROR: null root node returned by UiTestAutomationBridge.'], 'device');
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /is still settling.*read once/s,
      );
      expect(calls.filter((c) => c.includes('uiautomator dump'))).toHaveLength(1);
    });

    it('a dump TIMEOUT on a reachable device is "reachable but SLOW", not a bare "Command timed out"', async () => {
      const calls: string[] = [];
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        calls.push(full);
        if (full.includes('uiautomator dump')) throw new ExecError({ command: full, exitCode: null, stderr: '', timedOut: true });
        return { stdout: Buffer.from('device\n'), stderr: '' };
      };
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /device emulator-5554 is reachable but SLOW: uiautomator dump timed out after 15 s/,
      );
      expect(calls.at(-1)).toBe('adb -s emulator-5554 get-state');
    });

    // C5 (2026-10-09): a get-state that TIMES OUT carries no stderr of its own
    // — exec.ts substitutes node's "Command failed: <cmd>" — and the reply
    // quoted that as what adb "says". A get-state that never answered is a
    // hung adb server or transport, not a device state.
    it('get-state TIMING OUT is worded as a timeout, not as something adb said', async () => {
      const calls: string[] = [];
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        calls.push(full);
        throw execErrorLikeExec(full, null, '', { timedOut: true });
      };
      const err = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree().then(() => undefined, (e: Error) => e);
      expect(err?.message).toBe(
        'device emulator-5554 is not answering: adb get-state timed out after 5 s — the adb server or this ' +
          "device's transport is hung, not the app. Run `adb devices`: if it hangs too, `adb kill-server && " +
          'adb start-server`; if only this device is stuck, restart the emulator (or reconnect the USB cable). ' +
          'Not an averi or uiautomator fault. (uiautomator dump timed out after 15 s)',
      );
      expect(err?.message).not.toContain('says');
      expect(calls.at(-1)).toBe('adb -s emulator-5554 get-state');
    });

    it('get-state timing out after a dump that answered without XML keeps the dump as evidence', async () => {
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        if (full.includes('uiautomator dump')) return { stdout: Buffer.from('Killed'), stderr: '' };
        throw execErrorLikeExec(full, null, '', { timedOut: true });
      };
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /^device emulator-5554 is not answering: adb get-state timed out after 5 s — .*\(uiautomator dump returned no XML: Killed\)$/s,
      );
    });

    // Pins only that the answered branch is UNCHANGED (node's message, from an
    // empty stderr) — not an endorsement of the wording; real adb writes `error: …`.
    it('get-state that ANSWERED with a failure (exit 1) is still quoted as what adb says', async () => {
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        if (full.includes('uiautomator dump')) return { stdout: Buffer.from('Killed'), stderr: '' };
        throw execErrorLikeExec(full, 1, '');
      };
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /^device emulator-5554 is not reachable: adb get-state says "Command failed: adb -s emulator-5554 get-state"/,
      );
    });

    // A109: a get-state a signal ended has no answer to quote, so it names the signal.
    it.each([
      ['as exec builds it (node\'s line on stderr)', (full: string) => execErrorLikeExec(full, null, '', { signal: 'SIGKILL' })],
      ['with nothing on stderr', (full: string) => new ExecError({ command: full, exitCode: null, stderr: '', signal: 'SIGKILL' })],
    ])('get-state KILLED by a signal, %s, names the signal, not something adb said', async (_, killed) => {
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        if (full.includes('uiautomator dump')) return { stdout: Buffer.from('Killed'), stderr: '' };
        throw killed(full);
      };
      const err = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree().then(() => undefined, (e: Error) => e);
      expect(err?.message).toBe(
        'device emulator-5554 did not answer: adb get-state was killed by SIGKILL before it answered (from outside, or ' +
          "adb's own crash) — adb failed, not the app. Re-check `adb devices` and retry once; if adb keeps dying, " +
          '`adb kill-server && adb start-server`. Not an averi or uiautomator fault. (uiautomator dump returned no XML: Killed)',
      );
    });

    it('get-state that its own timeout killed stays a timeout, though its signal is set too', async () => {
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        if (full.includes('uiautomator dump')) return { stdout: Buffer.from('Killed'), stderr: '' };
        throw execErrorLikeExec(full, null, '', { timedOut: true, signal: 'SIGKILL' });
      };
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /^device emulator-5554 is not answering: adb get-state timed out after 5 s — /,
      );
    });

    it('adb itself failing on the dump (device not found, exit 255) is diagnosed as unreachable, with the cause kept', async () => {
      const fn: ExecFn = async (cmd, args) => {
        const full = [cmd, ...args].join(' ');
        throw new ExecError({ command: full, exitCode: full.includes('get-state') ? 1 : 255, stderr: "error: device 'emulator-5554' not found" });
      };
      const err = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree().then(() => undefined, (e: Error) => e);
      expect(err?.message).toMatch(/device emulator-5554 is not reachable: adb get-state says "device 'emulator-5554' not found"/);
      expect(err?.message).toContain('adb could not run uiautomator dump');
      expect(err?.cause).toBeInstanceOf(ExecError);
    });

    // A100 (2026-12-01 audit, B-20): any output with a `>` was parsed as the dump — a Java stack trace's `<init>` frame
    // has one, so uiautomator dying with a trace threw the parser's bare "contained no nodes" and never asked get-state.
    it('a Java stack trace (its `<init>` frame has a `>`) is no XML: diagnosed through get-state, the trace quoted', async () => {
      const trace =
        'java.lang.IllegalStateException: UiAutomationService android.accessibilityservice.IAccessibilityServiceClient$Stub$Proxy@1 already registered!\n' +
        '\tat android.app.UiAutomation.connect(UiAutomation.java:256)\n' +
        '\tat com.android.uiautomator.core.UiAutomationShellWrapper.<init>(UiAutomationShellWrapper.java:31)\n';
      const { fn, calls } = scripted([trace], offline);
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /^device emulator-5554 is not reachable: adb get-state says "device offline".*uiautomator dump returned no XML: java\.lang\.IllegalStateException/s,
      );
      expect(calls.at(-1)).toBe('adb -s emulator-5554 get-state');
    });

    it('Killed on a reachable device: the dump died on the guest, device still named', async () => {
      const { fn } = scripted(['Killed'], 'device');
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).uiTree()).rejects.toThrow(
        /returned no XML: Killed — adb get-state says "device", so the dump itself died on the guest/,
      );
    });
  });

  describe('isAppRunning distinguishes "no process" from "could not ask"', () => {
    // Fixtures are built the way exec.ts builds them (tests/helpers/exec-error.ts):
    // a real ExecError never has a blank stderr.
    const realShape = execErrorLikeExec;
    const throwing = (err: ExecError): ExecFn => async () => { throw err; };

    it('asks with `pidof <pkg> || true` and reads NOT running from an empty stdout, exit 0', async () => {
      const { fn, calls } = fakeExec({});
      expect(await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).isAppRunning('md.bank.app')).toBe(false);
      expect(calls).toEqual(['adb -s e shell pidof md.bank.app || true']);
    });
    it('a pid on stdout is running', async () => {
      const { fn } = fakeExec({ 'adb -s e shell pidof': '22698\n' });
      expect(await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).isAppRunning('md.bank.app')).toBe(true);
    });
    it('a non-zero exit shaped like exec.ts emits it propagates — it is the transport, not the app', async () => {
      const fn = throwing(realShape('adb -s e shell pidof x || true', 1, ''));
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).isAppRunning('x')).rejects.toThrow(/Command failed/);
    });
    it('a timeout propagates (device under load is not a dead app)', async () => {
      const fn = throwing(realShape('adb -s e shell pidof x || true', null, '', { timedOut: true }));
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).isAppRunning('x')).rejects.toThrow(/timed out/);
    });
    it('an adb-level error propagates (offline device is not a dead app)', async () => {
      const fn = throwing(realShape('adb -s e shell pidof x || true', 1, 'error: device offline'));
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).isAppRunning('x')).rejects.toThrow(/device offline/);
    });
    // Quoted, not refused — see adb-shell.ts; pinned through a real sh in adb-shell.test.ts.
    it('quotes a package name that could escape the shell, rather than refusing it', async () => {
      const { fn, calls } = fakeExec({});
      expect(await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).isAppRunning('x; rm -rf /')).toBe(false);
      expect(calls).toEqual(["adb -s e shell pidof 'x; rm -rf /' || true"]);
    });
  });

  it('tapElement resolves a selector and taps the rect center', async () => {
    const { fn, calls } = fakeExec({ 'adb -s emulator-5554 exec-out uiautomator': UIAUTOMATOR_XML });
    await tapElement(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }), 'id:pin_key_2', { eyes: NO_EYES, ambiguous: 'refuse' });
    expect(calls.at(-1)).toBe('adb -s emulator-5554 shell input tap 540 1350');
  });

  it('typeText sends one input-text call per character (bulk injection drops chars on Compose fields)', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).typeText('a $b');
    expect(calls).toEqual([
      'adb -s emulator-5554 shell input text a',
      'adb -s emulator-5554 shell input text %s',
      // quoted for the device's sh (adb-shell.ts), not backslash-escaped here
      "adb -s emulator-5554 shell input text '$'",
      'adb -s emulator-5554 shell input text b',
      // DPAD_LEFT + DPAD_RIGHT: the cursor nudge that commits GBoard's trailing
      // composition span, so the last character survives a following BACK or tap.
      'adb -s emulator-5554 shell input keyevent 21',
      'adb -s emulator-5554 shell input keyevent 22',
    ]);
  });

  // The iOS side of this (2026-10-07, docs/bugs/2026-10-07-ios-fill-empty-
  // value-fails-in-idb.md) returns before idb; Android's loop runs zero times
  // for "", but without a guard the commit nudge (DPAD_LEFT, DPAD_RIGHT, a
  // sleep) would still go out: the contract says "" types nothing on both.
  it('typeText with an empty string sends nothing: neither a character nor the commit nudge', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).typeText('');
    expect(calls).toEqual([]);
  });

  it('launch with clearState clears app data first', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn })
      .launch('md.bank.app', { clearState: true });
    expect(calls[0]).toBe('adb -s emulator-5554 shell pm clear md.bank.app');
    expect(calls[1]).toContain('monkey -p md.bank.app');
  });

  it('launch with an activity uses am start -n, not monkey (monkey may pick LeakCanary)', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn })
      .launch('md.bank.app', { activity: '.MainActivity' });
    expect(calls).toEqual([
      'adb -s emulator-5554 shell am start -n md.bank.app/.MainActivity',
    ]);
  });

  it('launch passes a full pkg/Activity component through unchanged', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn })
      .launch('md.bank.app', { activity: 'md.bank.app/md.bank.ShareActivity' });
    expect(calls[0]).toBe('adb -s emulator-5554 shell am start -n md.bank.app/md.bank.ShareActivity');
  });

  it('launch with an intent builds am start action/data/type/categories/extras', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).launch('md.bank.app', {
      activity: '.ShareActivity',
      intent: {
        action: 'android.intent.action.SEND',
        mimeType: 'image/png',
        categories: ['android.intent.category.DEFAULT'],
        extras: { qr: 'payload' },
      },
    });
    expect(calls[0]).toBe(
      'adb -s emulator-5554 shell am start -n md.bank.app/.ShareActivity ' +
        '-a android.intent.action.SEND -t image/png -c android.intent.category.DEFAULT --es qr payload',
    );
  });

  // 2026-10-03: an intent without an activity is scoped to the package, and
  // an `am start` that says it started nothing is an error. argv, not the
  // joined string: `-p` and its value are two arguments to adb.
  describe('launch — an intent without an activity, and am start failures', () => {
    const SEND = { action: 'android.intent.action.SEND', mimeType: 'text/plain' };
    type Answer = { stdout?: string; stderr?: string } | Error;
    /** Records argv; `am start` (and, if given, `pm clear`) answers with the given streams, or throws the given error. */
    const amAnswers = (answer: Answer = {}, pmClear: Answer = {}) => {
      const argvs: string[][] = [];
      const fn: ExecFn = async (_cmd, args) => {
        argvs.push(args);
        const reply = args.includes('am') ? answer : args.includes('pm') ? pmClear : {};
        if (reply instanceof Error) throw reply;
        return { stdout: Buffer.from(reply.stdout ?? ''), stderr: reply.stderr ?? '' };
      };
      return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }), argvs };
    };
    const UNRESOLVED =
      'Error: Activity not started, unable to resolve Intent { act=android.intent.action.SEND typ=text/plain flg=0x10000000 pkg=md.bank.app }';

    it('an intent and no activity → am start -p <package>: the intent stays inside the app', async () => {
      const { adapter, argvs } = amAnswers();
      await adapter.launch('md.bank.app', { intent: { ...SEND, data: 'bank://pay', categories: ['c.D'], extras: { k: 'v' } } });
      expect(argvs).toEqual([
        ['-s', 'e', 'shell', 'am', 'start', '-p', 'md.bank.app', '-a', 'android.intent.action.SEND',
          '-d', 'bank://pay', '-t', 'text/plain', '-c', 'c.D', '--es', 'k', 'v'],
        // D55b: after a `-p` start, D55's one focus read (is Android's chooser in front?)
        ['-s', 'e', 'shell', "dumpsys window displays | grep -E 'Display: mDisplayId=|mCurrentFocus=|mFocusedApp='"],
      ]);
    });

    it('an intent WITH an activity → -n names the component, and there is no -p beside it', async () => {
      const { adapter, argvs } = amAnswers();
      await adapter.launch('md.bank.app', { activity: '.ShareActivity', intent: SEND });
      expect(argvs).toEqual([
        ['-s', 'e', 'shell', 'am', 'start', '-n', 'md.bank.app/.ShareActivity', '-a', 'android.intent.action.SEND', '-t', 'text/plain'],
      ]);
    });

    it('an activity alone → -n only; neither → the monkey launcher pick, no am start', async () => {
      const { adapter, argvs } = amAnswers();
      await adapter.launch('md.bank.app', { activity: '.MainActivity' });
      await adapter.launch('md.bank.app');
      expect(argvs).toEqual([
        ['-s', 'e', 'shell', 'am', 'start', '-n', 'md.bank.app/.MainActivity'],
        ['-s', 'e', 'shell', 'monkey', '-p', 'md.bank.app', '--pct-syskeys', '0', '--pct-nav', '0', '--pct-majornav', '0', '-c', 'android.intent.category.LAUNCHER', '1'],
      ]);
    });

    const noActivityStarted = (said: string) =>
      'Android started no activity in md.bank.app for this intent (action android.intent.action.SEND, mime type text/plain) — ' +
      "an intent without an activity is delivered within the app's package. Either no exported activity there " +
      'declares a matching <intent-filter> (with category DEFAULT), or the one that does refused the launch ' +
      "(not exported / permission — am's message below says which). Fix the action/mime type or the manifest, " +
      `or name the activity explicitly: \`activity:\` on the launch step / launch_app. am start said: ${said}`;
    const messageOf = (launching: Promise<unknown>) => launching.then(() => 'resolved', (e: Error) => e.message);

    it.each([
      ['on stderr', { stdout: 'Starting: Intent { act=android.intent.action.SEND }\n', stderr: `${UNRESOLVED}\n` }],
      ['folded into stdout', { stdout: `Starting: Intent { act=android.intent.action.SEND }\n${UNRESOLVED}\n` }],
      ['with a non-zero exit', execErrorLikeExec('adb -s e shell am start', 1, `${UNRESOLVED}\n`)],
    ])('"unable to resolve Intent" %s → throws: nothing started in the package, and how to recover', async (_where, answer) => {
      const { adapter } = amAnswers(answer);
      expect(await messageOf(adapter.launch('md.bank.app', { intent: SEND }))).toBe(noActivityStarted(UNRESOLVED));
    });

    // The activity EXISTS here and refused: the message must not say none
    // handles the intent. am prints no `Error` line for it, only the exception.
    it('a refused launch (SecurityException, exit 255) → throws the same message, quoting the exception line', async () => {
      const DENIAL =
        'java.lang.SecurityException: Permission Denial: starting Intent { act=android.intent.action.SEND typ=text/plain pkg=md.bank.app ' +
        'cmp=md.bank.app/.ShareActivity } from null (pid=4242, uid=2000) not exported from uid 10190';
      const { adapter } = amAnswers(
        execErrorLikeExec(
          'adb -s e shell am start',
          255,
          `\nException occurred while executing 'start':\n${DENIAL}\n\tat com.android.server.wm.ActivityStarter.execute(ActivityStarter.java:1)\n`,
        ),
      );
      expect(await messageOf(adapter.launch('md.bank.app', { intent: SEND }))).toBe(noActivityStarted(DENIAL));
    });

    it('an explicit activity that does not exist → throws, naming the component and both of am\'s lines', async () => {
      const { adapter } = amAnswers({
        stdout: 'Starting: Intent { cmp=md.bank.app/.Missing }\n',
        stderr: 'Error type 3\nError: Activity class {md.bank.app/md.bank.app.Missing} does not exist.\n',
      });
      expect(await messageOf(adapter.launch('md.bank.app', { activity: '.Missing' }))).toBe(
        "Could not start md.bank.app/.Missing — check the activity name (the launch's `activity`, or " +
          'app.android.activity in averi.yaml), that the activity is exported, and that md.bank.app is installed. ' +
          'am start said: Error type 3 / Error: Activity class {md.bank.app/md.bank.app.Missing} does not exist.',
      );
    });

    it("a full other.pkg/Activity component → the message names THAT package as the one to install", async () => {
      const { adapter } = amAnswers({ stderr: 'Error type 3\n' });
      expect(await messageOf(adapter.launch('md.bank.app', { activity: 'com.other/.Entry' }))).toBe(
        "Could not start com.other/.Entry — check the activity name (the launch's `activity`, or " +
          'app.android.activity in averi.yaml), that the activity is exported, and that com.other is installed. ' +
          'am start said: Error type 3',
      );
    });

    // What a SUCCESSFUL am start may print — the row-per-case table is
    // runStart's (tests/adapters/android-start.test.ts); this row only pins
    // that the launch reads its am start through it.
    it('a launch whose echoed intent has "Error" mid-line resolves', async () => {
      const printed = 'Starting: Intent { act=android.intent.action.VIEW dat=app://x/Error/y pkg=md.bank.app }\n';
      await expect(amAnswers({ stdout: printed }).adapter.launch('md.bank.app', { intent: SEND })).resolves.toEqual({ holder: 'none' });
    });

    it('a timed-out am start passes through as the timeout, whatever it had printed', async () => {
      const timedOut = execErrorLikeExec('adb -s e shell am start', null, `${UNRESOLVED}\n`, { timedOut: true });
      await expect(amAnswers(timedOut).adapter.launch('md.bank.app', { intent: SEND })).rejects.toBe(timedOut);
    });

    it.each([
      ['a non-zero exit', execErrorLikeExec('adb -s e shell pm clear md.bank.app', 1, 'Error: java.lang.SecurityException: PID 4242 does not have permission\n')],
    ])('pm clear is not am start: %s with an Error line is passed through, and nothing is launched', async (_how, failure) => {
      const { adapter, argvs } = amAnswers({}, failure);
      await expect(adapter.launch('md.bank.app', { clearState: true, intent: SEND })).rejects.toBe(failure);
      expect(argvs).toEqual([['-s', 'e', 'shell', 'pm', 'clear', 'md.bank.app']]);
    });

    it('pm clear printing an Error line with exit 0 does not fail the launch here (its output is not am\'s)', async () => {
      const { adapter, argvs } = amAnswers({}, { stdout: 'Error: something pm said\n' });
      await expect(adapter.launch('md.bank.app', { clearState: true, intent: SEND })).resolves.toEqual({ holder: 'none' });
      expect(argvs).toHaveLength(3); // pm clear, am start -p, and D55b's focus read after it
    });

    it('a Warning is not a failure: a warm launch that only fronts the task resolves', async () => {
      const { adapter } = amAnswers({
        stdout: 'Starting: Intent { cmp=md.bank.app/.MainActivity }\n',
        stderr: 'Warning: Activity not started, its current task has been brought to the front\n',
      });
      await expect(adapter.launch('md.bank.app', { activity: '.MainActivity' })).resolves.toEqual({ holder: 'none' });
    });

    it('an adb failure that is not am\'s diagnosis passes through as it is', async () => {
      const offline = execErrorLikeExec('adb -s e shell am start', 255, "adb: device 'e' not found\n");
      const { adapter } = amAnswers(offline);
      await expect(adapter.launch('md.bank.app', { intent: SEND })).rejects.toBe(offline);
    });
  });

  // 2026-10-07: openDeepLink and the monkey launch read their start through
  // runStart too (android-start.ts) — the classification is pinned there;
  // these pin that each caller uses it and what its refusal says.
  describe('openDeepLink and the monkey launch — a start that started nothing throws', () => {
    /** Every adb call answers with the given streams, or throws the given error. */
    const answering = (answer: { stdout?: string; stderr?: string } | Error) => {
      const fn: ExecFn = async () => {
        if (answer instanceof Error) throw answer;
        return { stdout: Buffer.from(answer.stdout ?? ''), stderr: answer.stderr ?? '' };
      };
      return new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn });
    };
    const messageOf = (starting: Promise<unknown>) => starting.then(() => 'resolved', (e: Error) => e.message);
    const UNRESOLVED_VIEW =
      'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=nosuch://x flg=0x10000000 }';

    it('a deep link nothing handles (am exits 0 with an Error line) → throws, naming the url and quoting am', async () => {
      const adapter = answering({ stdout: 'Starting: Intent { act=android.intent.action.VIEW dat=nosuch://x }\n', stderr: `${UNRESOLVED_VIEW}\n` });
      expect(await messageOf(adapter.openDeepLink('nosuch://x'))).toBe(
        "Android opened nothing for nosuch://x — either no installed app has an activity whose intent filter " +
          "matches it (action VIEW and the url's scheme / host / path), or the one that does refused it " +
          "(not exported / permission — am's message below says which). Check the url, and that the app " +
          `meant to handle it is installed. am start said: ${UNRESOLVED_VIEW}`,
      );
    });

    it('a refusal at exit 0 has no cause, and no own `cause: undefined` either', async () => {
      const error = await answering({ stderr: `${UNRESOLVED_VIEW}\n` }).openDeepLink('nosuch://x').catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(Object.hasOwn(error as Error, 'cause')).toBe(false);
    });

    it('a deep link that started an activity resolves, with no note; an adb failure passes through as it is', async () => {
      await expect(answering({ stdout: 'Starting: Intent { act=android.intent.action.VIEW dat=bank://home }\n' }).openDeepLink('bank://home'))
        .resolves.toEqual({ holder: 'none' }); // no note (D49a's wait is iOS's)
      const offline = execErrorLikeExec('adb -s e shell am start', 255, "adb: device 'e' not found\n");
      await expect(answering(offline).openDeepLink('bank://home')).rejects.toBe(offline);
    });

    it("the monkey launch refused (exit 252, reason on stdout) → throws with monkey's reason and the way out", async () => {
      const failure = execErrorLikeExec('adb -s e shell monkey', 252, '', { stdout: '** No activities found to run, monkey aborted.\n' });
      const launching = answering(failure).launch('md.bank.app');
      await expect(launching).rejects.toMatchObject({ cause: failure });
      expect(await messageOf(launching)).toBe(
        'monkey started nothing in md.bank.app — check that md.bank.app is installed and has a launcher ' +
          'activity, or name the activity to start: `activity:` on the launch step / launch_app, or ' +
          'app.android.activity in averi.yaml — or monkey itself could not run; its line says which. ' +
          'monkey said: ** No activities found to run, monkey aborted.',
      );
    });

    it('the monkey launch: exit 0 resolves; an adb failure passes through as it is', async () => {
      await expect(answering({}).launch('md.bank.app')).resolves.toEqual({ holder: 'none' });
      const offline = execErrorLikeExec('adb -s e shell monkey', 255, "adb: device 'e' not found\n");
      await expect(answering(offline).launch('md.bank.app')).rejects.toBe(offline);
    });
  });

  // D55 (ADR 0041): after a start, ONE focus read asks whether Android's chooser is in front instead of an app. The
  // classification is android-chooser.test.ts's; these pin the calls, their order and each fallback to `{}`.
  describe('openDeepLink — the chooser in front (D55)', () => {
    const STARTED = 'Starting: Intent { act=android.intent.action.VIEW dat=averilab://shared/... }\n';
    const RESOLVER_FOCUS = (
      '  mCurrentFocus=Window{56b9ca0 u0 android/com.android.internal.app.ResolverActivity}\n' +
      '  mFocusedApp=ActivityRecord{6909a9c u0 android/com.android.internal.app.ResolverActivity} t2590}\n'
    );
    const LAB_FOCUS = (
      '  mCurrentFocus=Window{c6f91da u0 dev.averi.lab/dev.averi.lab.MainActivity}\n' +
      '  mFocusedApp=ActivityRecord{59ce9b8 u0 dev.averi.lab/.MainActivity} t8}\n'
    );
    const START = ['-s', 'e', 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'averilab://shared/open'];
    const FOCUS = ['-s', 'e', 'shell', "dumpsys window displays | grep -E 'Display: mDisplayId=|mCurrentFocus=|mFocusedApp='"];
    /** D55c: the chooser's tree, read once the focus read named it. */
    const DUMP = ['-s', 'e', 'exec-out', 'uiautomator', 'dump', '/dev/tty'];
    type Answer = { stdout?: string; stderr?: string } | Error;
    /** Records each call's argv and timeout; `am start`, the focus read and the dump answer as given, anything else empty. */
    const scripted = (start: Answer, focus: Answer, dump: Answer = {}) => {
      const argvs: string[][] = [];
      const timeouts: (number | undefined)[] = [];
      const fn: ExecFn = async (_cmd, args, opts) => {
        argvs.push(args);
        timeouts.push(opts?.timeoutMs);
        const reply = args.includes('am') ? start : args.some((a) => a.startsWith('dumpsys window displays')) ? focus : args.includes('uiautomator') ? dump : {};
        if (reply instanceof Error) throw reply;
        return { stdout: Buffer.from(reply.stdout ?? ''), stderr: reply.stderr ?? '' };
      };
      return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }), argvs, timeouts };
    };

    it('an app in front: the start, then one focus read — two calls in that order, no tree — and `{}`', async () => {
      const { adapter, argvs, timeouts } = scripted({ stdout: STARTED }, { stdout: LAB_FOCUS });
      await expect(adapter.openDeepLink('averilab://shared/open')).resolves.toEqual({ holder: 'none' });
      expect(argvs).toEqual([START, FOCUS]);
      expect(timeouts[1]).toBe(2_000);
    });

    it('the chooser in front, its dump printing no XML: `{ chooser: { component } }`, after the two calls and the one dump (5 s)', async () => {
      const { adapter, argvs, timeouts } = scripted({ stdout: STARTED }, { stdout: RESOLVER_FOCUS });
      await expect(adapter.openDeepLink('averilab://shared/open')).resolves.toEqual({
        holder: 'chooser',
        chooser: { component: 'android/com.android.internal.app.ResolverActivity' },
      });
      // D55c: the chooser named, its tree is read once.
      expect(argvs).toEqual([START, FOCUS, DUMP]);
      expect(timeouts[2]).toBe(5_000);
    });

    // D55c (ADR 0041's D55c amendment): the chooser named, ONE dump of its tree (5 s, never uiTree's 15 s, its retry or
    // its `get-state`), judged by android-chooser.ts#chooserSheet. Anything but the measured layout is today's outcome.
    it('the chooser in front, its dump batch-10\'s fresh chooser: the sheet beside the component', async () => {
      const xml = await readFile(new URL('../fixtures/uiautomator-lab-resolver.xml', import.meta.url), 'utf8');
      const { adapter, argvs, timeouts } = scripted({ stdout: STARTED }, { stdout: RESOLVER_FOCUS }, { stdout: `${xml}\nUI hierchary dumped to: /dev/tty\n` });
      await expect(adapter.openDeepLink('averilab://shared/open')).resolves.toEqual({
        holder: 'chooser',
        chooser: {
          component: 'android/com.android.internal.app.ResolverActivity',
          sheet: {
            title: 'Open with',
            apps: [
              { label: 'AveriLab', centre: { x: 540, y: 1727 } },
              { label: 'AveriLab', detail: 'AveriLab twin', centre: { x: 540, y: 1881 } },
            ],
            once: { label: 'Just once', centre: { x: 723, y: 2058 }, disabled: true },
            always: { label: 'Always', centre: { x: 936, y: 2058 }, disabled: true },
          },
        },
      });
      expect(argvs).toEqual([START, FOCUS, DUMP]);
      expect(timeouts[2]).toBe(5_000);
    });

    it('a dump that fails, times out, prints no XML, says "null root node", is cut short, or is not the chooser\'s layout: `{ chooser: { component } }` exactly — one dump, no retry, no get-state', async () => {
      const other = await readFile(new URL('../fixtures/uiautomator-lab-open.xml', import.meta.url), 'utf8');
      const resolver = await readFile(new URL('../fixtures/uiautomator-lab-resolver.xml', import.meta.url), 'utf8');
      const failures: Answer[] = [
        execErrorLikeExec('adb -s e exec-out uiautomator dump /dev/tty', 255, "adb: device 'e' not found\n"),
        execErrorLikeExec('adb -s e exec-out uiautomator dump /dev/tty', null, '', { timedOut: true }),
        new Error('boom'),
        {},
        { stdout: 'Killed\n' },
        { stdout: 'ERROR: null root node returned by UiTestAutomationBridge.\n' },
        { stdout: '<hierarchy rotation="0"></hierarchy>' },
        // A121: the chooser's whole sheet with no `</hierarchy>` after it: a cut dump is no dump.
        { stdout: resolver.slice(0, resolver.indexOf('</hierarchy>')) },
        { stdout: other },
      ];
      for (const dump of failures) {
        const { adapter, argvs } = scripted({ stdout: STARTED }, { stdout: RESOLVER_FOCUS }, dump);
        const outcome = await adapter.openDeepLink('averilab://shared/open');
        expect(outcome).toEqual({ holder: 'chooser', chooser: { component: 'android/com.android.internal.app.ResolverActivity' } });
        expect(outcome.holder === 'chooser' && 'sheet' in outcome.chooser).toBe(false);
        expect(argvs).toEqual([START, FOCUS, DUMP]);
      }
      expect(sleeps).toEqual([]);
    });

    it('a focus read that fails (grep found neither line, adb gone, a timeout) or says nothing: `{}`, the fail-open reply', async () => {
      const failed = execErrorLikeExec('adb -s e shell dumpsys', 1, '');
      for (const focus of [failed, new Error('timed out'), {}, { stdout: 'garbage\n' }]) {
        const { adapter, argvs } = scripted({ stdout: STARTED }, focus);
        await expect(adapter.openDeepLink('averilab://shared/open')).resolves.toEqual({ holder: 'none' });
        expect(argvs).toEqual([START, FOCUS]);
      }
    });

    it('a refused start still throws, before any focus read', async () => {
      const unresolved = 'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=nosuch://x flg=0x10000000 }';
      const { adapter, argvs } = scripted({ stderr: `${unresolved}\n` }, { stdout: RESOLVER_FOCUS });
      await expect(adapter.openDeepLink('nosuch://x')).rejects.toThrow(/^Android opened nothing for nosuch:\/\/x/);
      expect(argvs).toHaveLength(1);
    });

    it("launch_app's `-n` start pays nothing for D55: one `am start`, no focus read, `{}` (D55b reads after `-p` only)", async () => {
      const { adapter, argvs } = scripted({ stdout: STARTED }, { stdout: RESOLVER_FOCUS });
      await expect(adapter.launch('dev.averi.lab', { activity: '.Twin' })).resolves.toEqual({ holder: 'none' });
      expect(argvs).toEqual([['-s', 'e', 'shell', 'am', 'start', '-n', 'dev.averi.lab/.Twin']]);
    });
  });

  // D55b (ADR 0041's D55b amendment): launch_app with Android's chooser in front, on the batches' real replies
  // (averi_lab, API 33). After a `-p` start (an intent and no activity) D55's one focus read names the chooser in a ⚠
  // note — the headline stays "Launched", D56's shape on iOS; on monkey's refusal the same read names the chooser as also
  // in front, not as the cause (D73: with `--pct-syskeys 0` monkey starts over it on API 33). A failed or unmatched read adds
  // nothing; `-n` and monkey's success read nothing.
  // E4d / E4c: batch-10's D55 E4 (main 139256a2) — `launch_app {intent: VIEW averilab://shared/x}` from the launcher
  // replied "Launched dev.averi.lab on android", the focus read 1.5 s later naming the chooser
  // (dumpsys-window-focus-api33-b10-after-launch-intent.txt); a plain `launch_app dev.averi.lab` (monkey) under the
  // chooser replied "monkey started nothing … monkey said: ** SYS_KEYS has no physical keys …", blaming the install
  // and quoting the line D55b then took for an emulator warning (…-after-launch-monkey.txt). batch-11's D55b (main a5fefd32)
  // kept what batch-10 did not: the `-p` start's stdout (am-start-p-api33-b11-chooser.txt), averi's own
  // focus read at its return (…-b11-after-launch-intent-start*.txt: the chooser as the activity 10 of 10, the window
  // `null` 7 times and the chooser's own 3), and monkey's whole refusal under the chooser: exit 251 3 of 3, stdout its
  // `bash arg:` echoes, stderr its args ending `** SYS_KEYS …` (monkey-api33-b11-chooser-exit251-{stdout,stderr}.txt).
  // D73: that exit 251 was monkey's own validate() failing on its key categories, before any event and with or without a
  // chooser; those fixtures are kept as what a device that still refuses on `** SYS_KEYS` prints.
  describe('launch_app with the chooser in front (D55b)', () => {
    const fixtureText = (name: string) => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    /** E2's real `am start -a VIEW -d averilab://shared/open` stdout, the chooser raised (batch-10). */
    const STARTED = 'Starting: Intent { act=android.intent.action.VIEW dat=averilab://shared/... }\n';
    const RESOLVER = 'android/com.android.internal.app.ResolverActivity';
    const INTENT = { action: 'android.intent.action.VIEW', data: 'averilab://shared/x' };
    const START_P = ['-s', 'e', 'shell', 'am', 'start', '-p', 'dev.averi.lab', '-a', 'android.intent.action.VIEW', '-d', 'averilab://shared/x'];
    const MONKEY = ['-s', 'e', 'shell', 'monkey', '-p', 'dev.averi.lab', '--pct-syskeys', '0', '--pct-nav', '0', '--pct-majornav', '0', '-c', 'android.intent.category.LAUNCHER', '1'];
    const FOCUS = ['-s', 'e', 'shell', "dumpsys window displays | grep -E 'Display: mDisplayId=|mCurrentFocus=|mFocusedApp='"];
    /** D55c: the chooser's tree, read once the focus read named it after a `-p` start. */
    const DUMP = ['-s', 'e', 'exec-out', 'uiautomator', 'dump', '/dev/tty'];
    /** The one `** ` line batch-10's E4c reply quotes of monkey's stdout. */
    const MONKEY_LINE = '** SYS_KEYS has no physical keys but with factor 2.0%.';
    const ADVICE =
      'Take a ui_snapshot, tap the app you mean, then its "Just once" button if it shows one (never "Always": it ' +
      "changes the device's default for the intent it answers); press_key back drops the chooser. averi taps nothing itself.";
    /** Written on both sides of the seam (the words module, android.ts's NAME_THE_ACTIVITY): one constant, so changing only one fails here. */
    const NAME_THE_ACTIVITY = '`activity:` on the launch step / launch_app';
    const ALSO_IN_FRONT = `Android's chooser (${RESOLVER}) is also in front. ${ADVICE}`;
    const NOTE =
      'Android has not brought dev.averi.lab forward yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
      `is in front, and dev.averi.lab is not. ${ADVICE} Naming the activity (${NAME_THE_ACTIVITY}) starts it without the chooser.`;
    /** monkey's refusal, quoting `said`: the whole reply when the focus read names no chooser. */
    const monkeyRefused = (said: string) =>
      'monkey started nothing in dev.averi.lab — check that dev.averi.lab is installed and has a launcher activity, ' +
      `or name the activity to start: ${NAME_THE_ACTIVITY}, or app.android.activity in ` +
      `averi.yaml — or monkey itself could not run; its line says which. monkey said: ${said}`;
    type Answer = string | Error;
    /** Each call's argv and timeout; `am start` answers `start`, monkey `monkey`, the focus read `focus`, the dump `dump`, anything else ''. */
    const scripted = (answers: { start?: Answer; monkey?: Answer; focus: Answer; dump?: Answer }) => {
      const argvs: string[][] = [];
      const timeouts: (number | undefined)[] = [];
      const fn: ExecFn = async (_cmd, args, opts) => {
        argvs.push(args);
        timeouts.push(opts?.timeoutMs);
        const answer = args.includes('monkey') ? (answers.monkey ?? '')
          : args.includes('am') ? (answers.start ?? '')
            : args.some((a) => a.startsWith('dumpsys window')) ? answers.focus
              : args.includes('uiautomator') ? (answers.dump ?? '') : '';
        if (answer instanceof Error) throw answer;
        return { stdout: Buffer.from(answer), stderr: '' };
      };
      return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }), argvs, timeouts };
    };
    const failureOf = (launching: Promise<unknown>) => launching.then(() => undefined, (e: Error) => e);

    it('E4d: the `-p` start raised the chooser — one focus read after it (2 s), and "Launched" with the chooser named in its ⚠ note', async () => {
      const focus = await fixtureText('dumpsys-window-focus-api33-b10-after-launch-intent.txt');
      const { adapter, argvs, timeouts } = scripted({ start: STARTED, focus });
      const outcome = worded(await adapter.launch('dev.averi.lab', { intent: INTENT }));
      expect(outcome).toEqual({ note: NOTE });
      // D55c: the chooser named, its tree is read once (here it prints no XML).
      expect(argvs).toEqual([START_P, FOCUS, DUMP]);
      expect(timeouts[1]).toBe(2_000);
      expect(timeouts[2]).toBe(5_000);
      expect(launchText('android', { app: 'dev.averi.lab', note: outcome.note })).toBe(`Launched dev.averi.lab on android\n⚠ ${NOTE}`);
      expect(focus).toContain(`mFocusedApp=ActivityRecord{484f3c8 u0 ${RESOLVER}} t2694}`);
    });

    it("batch-11's D55b: the real `-p` stdout and averi's own read at its return — the note, the window `null` or the chooser's", async () => {
      const start = await fixtureText('am-start-p-api33-b11-chooser.txt');
      expect(start).toBe('Starting: Intent { act=android.intent.action.VIEW dat=averilab://shared/... pkg=dev.averi.lab }\n');
      for (const read of ['dumpsys-window-focus-api33-b11-after-launch-intent-start.txt', 'dumpsys-window-focus-api33-b11-after-launch-intent-start-chooser-window.txt']) {
        const { adapter, argvs } = scripted({ start, focus: await fixtureText(read) });
        await expect(adapter.launch('dev.averi.lab', { intent: INTENT }).then(worded)).resolves.toEqual({ note: NOTE });
        expect(argvs).toEqual([START_P, FOCUS, DUMP]);
      }
    });

    it('D55c: the `-p` start raised the chooser and its dump is batch-10\'s fresh chooser — the note quotes the sheet', async () => {
      const xml = await fixtureText('uiautomator-lab-resolver.xml');
      const { adapter, argvs, timeouts } = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt'), dump: xml });
      await expect(adapter.launch('dev.averi.lab', { intent: INTENT }).then(worded)).resolves.toEqual({
        note:
          'Android has not brought dev.averi.lab forward yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
          'is in front, and dev.averi.lab is not. Its sheet "Open with" lists the apps "AveriLab" at (540, 1727), "AveriLab" ' +
          '("AveriLab twin") at (540, 1881) and the buttons "Just once" at (723, 2058) (disabled), "Always" at (936, 2058) ' +
          '(disabled). Tap the app\'s row at its x and y (one tap only selects it and enables the buttons), then tap id:button_once (never ' +
          "id:button_always: it changes the device's default for the intent it answers); press_key back drops the chooser. " +
          'averi taps nothing itself. Naming the activity (`activity:` on the launch step / launch_app) starts it without ' +
          'the chooser.',
      });
      expect(argvs).toEqual([START_P, FOCUS, DUMP]);
      expect(timeouts[2]).toBe(5_000);
    });

    it('D55c: after the `-p` start a dump that fails, times out, prints no XML, says "null root node", is cut short, or is not the chooser\'s: D55b\'s note byte for byte — one dump, no retry, no get-state', async () => {
      const resolver = await fixtureText('uiautomator-lab-resolver.xml');
      const failures: Answer[] = [
        execErrorLikeExec('adb -s e exec-out uiautomator dump /dev/tty', 255, "adb: device 'e' not found\n"),
        execErrorLikeExec('adb -s e exec-out uiautomator dump /dev/tty', null, '', { timedOut: true }),
        new Error('boom'),
        '',
        'Killed\n',
        'ERROR: null root node returned by UiTestAutomationBridge.\n',
        '<hierarchy rotation="0"></hierarchy>',
        resolver.slice(0, resolver.indexOf('</hierarchy>')),
        await fixtureText('uiautomator-lab-open.xml'),
      ];
      for (const dump of failures) {
        const { adapter, argvs } = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt'), dump });
        await expect(adapter.launch('dev.averi.lab', { intent: INTENT }).then(worded)).resolves.toEqual({ note: NOTE });
        expect(argvs).toEqual([START_P, FOCUS, DUMP]);
      }
      expect(sleeps).toEqual([]);
    });

    it('D55c: an app in front after the `-p` start, or `-n`, never dumps — even with a dump that would quote a sheet', async () => {
      const xml = await fixtureText('uiautomator-lab-resolver.xml');
      const lab = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b10-lab-window-null.txt'), dump: xml });
      await expect(lab.adapter.launch('dev.averi.lab', { intent: INTENT })).resolves.toEqual({ holder: 'none' });
      expect(lab.argvs).toEqual([START_P, FOCUS]);
      const named = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt'), dump: xml });
      await expect(named.adapter.launch('dev.averi.lab', { activity: '.Twin', intent: INTENT })).resolves.toEqual({ holder: 'none' });
      expect(named.argvs).toHaveLength(1);
    });

    it("D55c: monkey's success never dumps — one call, `{}`, even with the chooser's focus and tree on offer", async () => {
      const { adapter, argvs } = scripted({ monkey: 'Events injected: 1\n', focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt'), dump: await fixtureText('uiautomator-lab-resolver.xml') });
      await expect(adapter.launch('dev.averi.lab')).resolves.toEqual({ holder: 'none' });
      expect(argvs).toEqual([MONKEY]);
    });

    it("D55c: monkey's refusal under the chooser never dumps — its line, the chooser also in front, two calls", async () => {
      const failure = execErrorLikeExec('adb -s e shell monkey', 251, await fixtureText('monkey-api33-b11-chooser-exit251-stderr.txt'), {
        stdout: await fixtureText('monkey-api33-b11-chooser-exit251-stdout.txt'),
      });
      const { adapter, argvs } = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt'), dump: await fixtureText('uiautomator-lab-resolver.xml') });
      expect((await failureOf(adapter.launch('dev.averi.lab')))?.message).toBe(`${monkeyRefused(MONKEY_LINE)} ${ALSO_IN_FRONT}`);
      expect(argvs).toEqual([MONKEY, FOCUS]);
    });

    it('the `-p` start with an app in front (batch-10\'s one-handler control read): `{}`, the plain "Launched" byte for byte', async () => {
      const { adapter, argvs } = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b10-lab-window-null.txt') });
      const answer = await adapter.launch('dev.averi.lab', { intent: INTENT });
      expect(answer).toEqual({ holder: 'none' });
      expect(argvs).toEqual([START_P, FOCUS]);
      expect(launchText('android', { app: 'dev.averi.lab', note: worded(answer).note })).toBe('Launched dev.averi.lab on android');
    });

    it('a focus read that fails (grep found nothing, adb gone, a timeout) or says nothing: `{}` — fail open, two calls', async () => {
      const failed = execErrorLikeExec('adb -s e shell dumpsys', 1, '');
      const timedOut = execErrorLikeExec('adb -s e shell dumpsys', null, '', { timedOut: true });
      for (const focus of [failed, timedOut, new Error('timed out'), '', 'garbage\n']) {
        const { adapter, argvs } = scripted({ start: STARTED, focus });
        await expect(adapter.launch('dev.averi.lab', { intent: INTENT })).resolves.toEqual({ holder: 'none' });
        expect(argvs).toEqual([START_P, FOCUS]);
      }
    });

    it('a refused `-p` start still throws launchRefused, before any focus read', async () => {
      const unresolved = 'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=averilab://shared/x flg=0x10000000 pkg=dev.averi.lab }';
      const { adapter, argvs } = scripted({ start: `${STARTED}${unresolved}\n`, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt') });
      const error = await failureOf(adapter.launch('dev.averi.lab', { intent: INTENT }));
      expect(error?.message).toContain(`am start said: ${unresolved}`);
      expect(error?.message).not.toContain('chooser');
      expect(argvs).toEqual([START_P]);
    });

    it('clearState with a `-p` start: `pm clear`, the start, then the focus read — in that order', async () => {
      const { adapter, argvs } = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt') });
      await expect(adapter.launch('dev.averi.lab', { intent: INTENT, clearState: true }).then(worded)).resolves.toEqual({ note: NOTE });
      expect(argvs).toEqual([['-s', 'e', 'shell', 'pm', 'clear', 'dev.averi.lab'], START_P, FOCUS, DUMP]);
    });

    it('`-n` with the same intent pays nothing: one `am start`, `{}` though the chooser is in front (the route around it)', async () => {
      const { adapter, argvs } = scripted({ start: STARTED, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt') });
      await expect(adapter.launch('dev.averi.lab', { activity: '.Twin', intent: INTENT })).resolves.toEqual({ holder: 'none' });
      expect(argvs).toEqual([['-s', 'e', 'shell', 'am', 'start', '-n', 'dev.averi.lab/.Twin', '-a', 'android.intent.action.VIEW', '-d', 'averilab://shared/x']]);
    });

    it("monkey's success pays nothing: one call, `{}` — no focus read though a chooser would be named", async () => {
      const { adapter, argvs } = scripted({ monkey: 'Events injected: 1\n', focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt') });
      await expect(adapter.launch('dev.averi.lab')).resolves.toEqual({ holder: 'none' });
      expect(argvs).toEqual([MONKEY]);
    });

    it("D73: `** SYS_KEYS` alone under the chooser (batch-11's real exit 251) is monkey's reason: quoted, the chooser only also in front, never the cause", async () => {
      const failure = execErrorLikeExec('adb -s e shell monkey', 251, await fixtureText('monkey-api33-b11-chooser-exit251-stderr.txt'), {
        stdout: await fixtureText('monkey-api33-b11-chooser-exit251-stdout.txt'),
      });
      const { adapter, argvs, timeouts } = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt') });
      const error = await failureOf(adapter.launch('dev.averi.lab'));
      expect(error?.message).toBe(`${monkeyRefused(MONKEY_LINE)} ${ALSO_IN_FRONT}`);
      expect(error?.cause).toBe(failure);
      expect(argvs).toEqual([MONKEY, FOCUS]);
      expect(timeouts[1]).toBe(2_000);
    });

    // A recorded oddity: batch-10 noted exit 252 and this line on stdout; every later run of it is exit 251, on stderr.
    it("D73: the line on stdout (batch-10's reply), the chooser read 1.5 s later: the same error", async () => {
      const failure = execErrorLikeExec('adb -s e shell monkey', 252, '', { stdout: `${MONKEY_LINE}\n` });
      const { adapter, argvs } = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b10-after-launch-monkey.txt') });
      const error = await failureOf(adapter.launch('dev.averi.lab'));
      expect(error?.message).toBe(`${monkeyRefused(MONKEY_LINE)} ${ALSO_IN_FRONT}`);
      expect(error?.cause).toBe(failure);
      expect(argvs).toEqual([MONKEY, FOCUS]);
    });

    it("D73, measured: no launcher activity under the chooser (exit 252, stdout its line): monkey's reason leads, the chooser also in front", async () => {
      const noActivities = '** No activities found to run, monkey aborted.';
      const failure = execErrorLikeExec('adb -s e shell monkey', 252, '', { stdout: `${noActivities}\n` });
      const { adapter, argvs } = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt') });
      const error = await failureOf(adapter.launch('dev.averi.lab'));
      expect(error?.message).toBe(`${monkeyRefused(noActivities)} ${ALSO_IN_FRONT}`);
      expect(error?.cause).toBe(failure);
      expect(argvs).toEqual([MONKEY, FOCUS]);
    });

    it('D73: every `** ` line is quoted, the SYS_KEYS one beside a real one too, chooser or not', async () => {
      const noActivities = '** No activities found to run, monkey aborted.';
      const failure = execErrorLikeExec('adb -s e shell monkey', 252, `${MONKEY_LINE}\n`, { stdout: `${noActivities}\n` });
      const said = monkeyRefused(`${noActivities} / ${MONKEY_LINE}`);
      const underChooser = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt') });
      expect((await failureOf(underChooser.adapter.launch('dev.averi.lab')))?.message).toBe(`${said} ${ALSO_IN_FRONT}`);
      const noChooser = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b10-launcher.txt') });
      expect((await failureOf(noChooser.adapter.launch('dev.averi.lab')))?.message).toBe(said);
    });

    it('monkey refused with no chooser named (an app or launcher in front, a failed or empty read): the refusal alone, two calls', async () => {
      const failure = execErrorLikeExec('adb -s e shell monkey', 251, await fixtureText('monkey-api33-b11-chooser-exit251-stderr.txt'), {
        stdout: await fixtureText('monkey-api33-b11-chooser-exit251-stdout.txt'),
      });
      const noChooser = [
        await fixtureText('dumpsys-window-focus-api33-b10-launcher.txt'),
        await fixtureText('dumpsys-window-focus-api33-b10-lab-window-null.txt'),
        execErrorLikeExec('adb -s e shell dumpsys', 1, ''),
        '',
      ];
      for (const focus of noChooser) {
        const { adapter, argvs } = scripted({ monkey: failure, focus });
        const error = await failureOf(adapter.launch('dev.averi.lab'));
        expect(error?.message).toBe(monkeyRefused(MONKEY_LINE));
        expect(error?.cause).toBe(failure);
        expect(argvs).toEqual([MONKEY, FOCUS]);
      }
    });

    it('a monkey failure with no diagnosis (adb gone, a timeout) passes through as it is, with no focus read', async () => {
      const offline = execErrorLikeExec('adb -s e shell monkey', 255, "adb: device 'e' not found\n");
      const timedOut = execErrorLikeExec('adb -s e shell monkey', null, '', { timedOut: true });
      for (const failure of [offline, timedOut]) {
        const { adapter, argvs } = scripted({ monkey: failure, focus: await fixtureText('dumpsys-window-focus-api33-b11-after-launch-monkey.txt') });
        await expect(adapter.launch('dev.averi.lab')).rejects.toBe(failure);
        expect(argvs).toEqual([MONKEY]);
      }
    });
  });

  it('viewport parses wm size (Override beats Physical), says Android windows may sit beside system bars, and caches', async () => {
    const { fn, calls } = fakeExec({
      'adb -s emulator-5554 shell wm size': 'Physical size: 1080x2280\nOverride size: 1000x2000\n',
    });
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    const screen = { width: 1000, height: 2000, windowsBesideSystemBars: true };
    expect(await adapter.viewport()).toEqual(screen);
    expect(await adapter.viewport()).toEqual(screen);
    expect(calls.filter((c) => c.includes('wm size'))).toHaveLength(1);
  });

  // adapters/types.ts#viewport: a
  // FAILED read is not kept — kept, one transient `wm size` failure would
  // strip the device-screen witness for the life of the server.
  it('viewport does not memoize a FAILED read: the next call asks wm size again, and its success is kept', async () => {
    const responses: Record<string, string> = { 'adb -s emulator-5554 shell wm size': 'error: device offline\n' };
    const { fn, calls } = fakeExec(responses);
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    await expect(adapter.viewport()).rejects.toThrow(/Cannot parse wm size output/);
    responses['adb -s emulator-5554 shell wm size'] = 'Physical size: 1080x2400\n';
    expect(await adapter.viewport()).toMatchObject({ width: 1080, height: 2400 });
    expect(await adapter.viewport()).toMatchObject({ width: 1080, height: 2400 });
    expect(calls.filter((c) => c.includes('wm size'))).toHaveLength(2);
  });

  it('viewport({ fresh: true }) reads wm size again and replaces the memo — a `wm size` override since the first read', async () => {
    const responses: Record<string, string> = { 'adb -s emulator-5554 shell wm size': 'Physical size: 1080x2220\nOverride size: 720x1600\n' };
    const { fn, calls } = fakeExec(responses);
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    expect(await adapter.viewport()).toMatchObject({ width: 720, height: 1600 });
    responses['adb -s emulator-5554 shell wm size'] = 'Physical size: 1080x2220\n';
    expect(await adapter.viewport()).toMatchObject({ width: 720, height: 1600 }); // memoized
    expect(await adapter.viewport({ fresh: true })).toMatchObject({ width: 1080, height: 2220 });
    expect(await adapter.viewport()).toMatchObject({ width: 1080, height: 2220 }); // the fresh read is the memo now
    expect(calls.filter((c) => c.includes('wm size'))).toHaveLength(2);
  });

  it('clearText moves to end, then one keyevent per call (batches drop events in the IME queue)', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).clearText(2);
    expect(calls).toEqual([
      'adb -s emulator-5554 shell input keyevent 123', // MOVE_END
      'adb -s emulator-5554 shell input keyevent 67',
      'adb -s emulator-5554 shell input keyevent 67',
      'adb -s emulator-5554 shell input keyevent 112',
      'adb -s emulator-5554 shell input keyevent 112',
    ]);
  });

  it('clearText(0) is a no-op', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).clearText(0);
    expect(calls).toHaveLength(0);
  });
});

describe('typeText pacing (measured anti-flake behaviour)', () => {
  /**
   * The 100ms per character and the 150ms settle after the cursor nudge are
   * not arbitrary: bulk injection and unpaced per-char injection were both
   * measured dropping characters on Compose fields (2026-08-05, 3-of-11 and
   * 5-of-8 respectively); 100ms doubles the 50ms floor the 2026-10-31
   * measurement left (android.ts#TYPING_PACE_MS). Setting either to 0
   * must fail, or the next person "simplifying" the delays gets a green suite
   * and a flaky login.
   */
  it('waits 100ms after each of 20 characters and 150ms after the commit nudge', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).typeText('Jan Novak Bratislava');

    // Twenty characters paced at 100ms, then the DPAD nudge settle at 150ms.
    expect(sleeps).toEqual([...Array<number>(20).fill(100), 150]);
    // The nudge itself must still bracket that final wait.
    expect(calls.slice(-2)).toEqual([
      'adb -s emulator-5554 shell input keyevent 21',
      'adb -s emulator-5554 shell input keyevent 22',
    ]);
  });

  // The "" pin above sees adb calls only; this one sees the 150ms settle, so
  // an early return that drops the key events but keeps the sleep still fails.
  it('waits for nothing on an empty string: no pacing, no settle after a nudge that is not sent', async () => {
    const { fn, calls } = fakeExec({});
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).typeText('');

    expect(sleeps).toEqual([]);
    expect(calls).toEqual([]);
  });
});

/**
 * `adb shell dumpsys window displays`, captured whole on 2026-10-03 (the app
 * package renamed to com.example.app, nothing else touched):
 * - api33-keyboard-shown: emulator-5554 (Pixel_3a, API 33, 1080x2220), the
 *   Settings search field focused, GBoard up;
 * - api33-keyboard-hidden: the same device with no keyboard up;
 * - api36-no-ime-source: a freshly booted Pixel_4 AVD (API 36, 1080x2280) on
 *   its lock screen — it has not shown a keyboard since boot, and its insets
 *   list has NO ime entry.
 * None of them is a keyboard SHOWN on API 34+ (that AVD is PIN-locked): the
 * `type=ime` line below is built from AOSP's InsetsSource.dump on the layout
 * the API 36 fixture verifies for the other types. The lab's API 37 captures
 * hold measured ones (tests/fixtures/truth/android-averi_lab37-api37).
 */
const dumpsys = (name: string) => readFile(new URL(`../fixtures/dumpsys-window-displays-${name}.txt`, import.meta.url), 'utf8');

describe('AndroidAdapter.keyboard.state — is a soft keyboard shown, and which rect does it cover', () => {
  it('is exactly one adb call — `shell dumpsys window displays`, with a 2 s budget — and is asked afresh every time', async () => {
    const calls: { full: string; timeoutMs?: number }[] = [];
    const dump = await dumpsys('api33-keyboard-shown');
    const fn: ExecFn = async (cmd, args, opts) => {
      calls.push({ full: [cmd, ...args].join(' '), timeoutMs: opts?.timeoutMs });
      return { stdout: Buffer.from(dump), stderr: '' };
    };
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    expect((await adapter.keyboard.state()).state).toBe('shown');
    expect(calls).toEqual([{ full: 'adb -s emulator-5554 shell dumpsys window displays', timeoutMs: 2_000 }]);
    await adapter.keyboard.state();
    expect(calls).toHaveLength(2); // not memoized: the answer changes with every focus
  });

  it.each([
    ['adb exits non-zero', execErrorLikeExec('adb shell dumpsys window displays', 1, "error: device 'emulator-5554' not found")],
    ['the call times out', execErrorLikeExec('adb shell dumpsys window displays', null, '', { timedOut: true })],
    ['adb cannot be spawned', new Error('spawn adb ENOENT')],
  ])('a failing call does not throw into the tap — %s → unknown', async (_name, failure) => {
    const fn: ExecFn = async () => {
      throw failure;
    };
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).keyboard.state()).resolves.toEqual({ state: 'unknown' });
  });

  // The guard driven end to end through this adapter — the adb call order of
  // a dismissal and of the stale-window wait — is tests/integration/android-keyboard.test.ts.
});

/**
 * The system status bar's band (2026-10-12, docs/bugs/2026-10-10-android-tap-
 * and-scroll-until-treat-the-system-status-bar-as-app-screen.md): Google
 * Contacts draws edge-to-edge, and with its app bar collapsed uiautomator
 * dumps `text 'All contacts' 149,0 213x6` under the status bar — a tap at
 * (256,3) went to the status bar. The adapter reports the VISIBLE status
 * bar's height as `DeviceScreen.statusBand`, read out of the same
 * `dumpsys window displays` the keyboard state reads, with the screen size.
 */
describe('AndroidAdapter.viewport — the status band, out of `dumpsys window displays`', () => {
  const STATUS_33 = (frame: string, visible = 'true') => `        InsetsSource type=ITYPE_STATUS_BAR frame=${frame} visible=${visible} insetsRoundedCornerFrame=false`;
  const STATUS_36 = (frame: string, visible = 'true') =>
    `        InsetsSource id=ab460000 type=statusBars frame=${frame} visible=${visible} flags= sideHint=TOP boundingRects=null`;
  const lines = (...l: string[]) => `    mInsetsState:\n${l.join('\n')}\n    InsetsSourceProviders:\n`;

  it('viewport reads wm size, then `dumpsys window displays` with a 2 s budget, and reports the bands with the screen — both memoized', async () => {
    const dump = await dumpsys('api33-keyboard-hidden');
    const calls: { full: string; timeoutMs?: number }[] = [];
    const fn: ExecFn = async (cmd, args, opts) => {
      const full = [cmd, ...args].join(' ');
      calls.push({ full, timeoutMs: opts?.timeoutMs });
      return { stdout: Buffer.from(full.endsWith('wm size') ? 'Physical size: 1080x2220\n' : dump), stderr: '' };
    };
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    const screen = { width: 1080, height: 2220, windowsBesideSystemBars: true, statusBand: 66, navigationBand: 2154 };
    expect(await adapter.viewport()).toEqual(screen);
    expect(await adapter.viewport()).toEqual(screen);
    expect(calls.map((c) => c.full)).toEqual(['adb -s emulator-5554 shell wm size', 'adb -s emulator-5554 shell dumpsys window displays']);
    expect(calls[1].timeoutMs).toBe(2_000);
  });

  it('viewport({ fresh: true }) reads the band again: a status bar an app has hidden since the first read is gone from the memo', async () => {
    let hidden = false;
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      const out = full.endsWith('wm size') ? 'Physical size: 1080x2220\n' : lines(STATUS_33('[0,0][1080,66]', String(!hidden)));
      return { stdout: Buffer.from(out), stderr: '' };
    };
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    expect((await adapter.viewport()).statusBand).toBe(66);
    hidden = true;
    expect((await adapter.viewport()).statusBand).toBe(66); // memoized
    expect(await adapter.viewport({ fresh: true })).toEqual({ width: 1080, height: 2220, windowsBesideSystemBars: true });
  });

  /** An adb whose status-bar answer is `bar()` — a dump line, or an error to throw — counting the band reads. */
  const scripted = (bar: () => string | Error) => {
    const reads: string[] = [];
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.endsWith('wm size')) return { stdout: Buffer.from('Physical size: 1080x2220\n'), stderr: '' };
      if (full.endsWith('dumpsys window displays')) {
        reads.push(full);
        const answer = bar();
        if (answer instanceof Error) throw answer;
        return { stdout: Buffer.from(answer), stderr: '' };
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }), reads };
  };

  // The registry keeps one adapter per device for the server's life,
  // and a failed first read was kept as "no band" — a cold device's 2 s timeout switched the band read off for good.
  it('a band read that FAILED FAST (adb exits non-zero) is not kept: the next viewport() asks again, and the first answer is kept', async () => {
    let answer: string | Error = execErrorLikeExec('adb shell dumpsys window displays', 1, 'error: closed');
    const { adapter, reads } = scripted(() => answer);
    expect((await adapter.viewport()).statusBand).toBeUndefined(); // fail open
    answer = lines(STATUS_33('[0,0][1080,66]'));
    expect((await adapter.viewport()).statusBand).toBe(66);
    expect((await adapter.viewport()).statusBand).toBe(66);
    expect(reads).toHaveLength(2); // the failure, the answer — then kept
  });

  // Retried every call, a hung dumpsys would cost up to 2 s on each viewport().
  it('a band read that TIMED OUT is kept as no band: the next viewport() makes no dumpsys call — until launch, or a fresh read', async () => {
    let answer: string | Error = execErrorLikeExec('adb shell dumpsys window displays', null, '', { timedOut: true });
    const { adapter, reads } = scripted(() => answer);
    expect((await adapter.viewport()).statusBand).toBeUndefined(); // fail open
    answer = lines(STATUS_33('[0,0][1080,66]'));
    expect((await adapter.viewport()).statusBand).toBeUndefined();
    expect(reads).toHaveLength(1); // not asked again
    await adapter.launch('com.google.android.contacts');
    expect((await adapter.viewport()).statusBand).toBe(66);
    expect(reads).toHaveLength(2);
    answer = execErrorLikeExec('adb shell dumpsys window displays', null, '', { timedOut: true });
    await adapter.viewport({ fresh: true });
    answer = lines(STATUS_33('[0,0][1080,66]'));
    expect((await adapter.viewport()).statusBand).toBeUndefined(); // the fresh read timed out: kept as none
    expect((await adapter.viewport({ fresh: true })).statusBand).toBe(66);
    expect(reads).toHaveLength(4);
  });

  it('an ANSWER of no band (the bar hidden) is kept, like a band — and launch drops either, so the next viewport() reads it again', async () => {
    let hidden = true;
    const { adapter, reads } = scripted(() => lines(STATUS_33('[0,0][1080,66]', String(!hidden))));
    expect((await adapter.viewport()).statusBand).toBeUndefined();
    hidden = false;
    expect((await adapter.viewport()).statusBand).toBeUndefined(); // kept: no launch, no fresh read
    expect(reads).toHaveLength(1);
    await adapter.launch('com.google.android.contacts');
    expect((await adapter.viewport()).statusBand).toBe(66);
    hidden = true;
    await adapter.launch('com.example.player');
    expect((await adapter.viewport()).statusBand).toBeUndefined();
    expect(reads).toHaveLength(3);
  });

  it('a band read in flight when launch runs keeps no answer: the next viewport() reads the new app\'s bar', async () => {
    let release: (out: string) => void = () => {};
    let reads = 0;
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.endsWith('wm size')) return { stdout: Buffer.from('Physical size: 1080x2220\n'), stderr: '' };
      if (full.endsWith('dumpsys window displays')) {
        reads++;
        if (reads === 1) return { stdout: Buffer.from(await new Promise<string>((r) => (release = r))), stderr: '' };
        return { stdout: Buffer.from(lines(STATUS_33('[0,0][1080,66]', 'false'))), stderr: '' };
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    const before = adapter.viewport();
    await vi.waitFor(() => expect(reads).toBe(1));
    await adapter.launch('com.example.player');
    release(lines(STATUS_33('[0,0][1080,66]'))); // the previous app's bar, answered after the launch
    expect((await before).statusBand).toBe(66);
    expect((await adapter.viewport()).statusBand).toBeUndefined(); // read again: the player hides it
    expect(reads).toBe(2);
  });

  /**
   * An adb whose band reads each wait for the test to answer them (`answers[i]`, in the order they were asked); `am
   * start` says `amStart` on its stdout.
   */
  const held = (amStart = '') => {
    const answers: ((out: string | Error) => void)[] = [];
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.endsWith('wm size')) return { stdout: Buffer.from('Physical size: 1080x2220\n'), stderr: '' };
      if (full.includes(' am start ')) return { stdout: Buffer.from(amStart), stderr: '' };
      if (full.endsWith('dumpsys window displays')) {
        const answer = await new Promise<string | Error>((r) => answers.push(r));
        if (answer instanceof Error) throw answer;
        return { stdout: Buffer.from(answer), stderr: '' };
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }), answers };
  };

  // A100 (2026-12-01 audit, B-21): a fresh read did not stop a read begun before it, so a plain read timing
  // out after it was kept over the fresh answer — "no band" until the next launch.
  it('a plain read that TIMES OUT after a fresh read answered keeps nothing: the fresh answer stands', async () => {
    const { adapter, answers } = held();
    const plain = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const fresh = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](lines(STATUS_33('[0,0][1080,66]')));
    expect((await fresh).statusBand).toBe(66);
    answers[0](execErrorLikeExec('adb shell dumpsys window displays', null, '', { timedOut: true }));
    expect((await plain).statusBand).toBeUndefined(); // its own caller fails open
    expect((await adapter.viewport()).statusBand).toBe(66); // kept: the fresh answer, no read
    expect(answers).toHaveLength(2);
  });

  it('a plain read that ANSWERS after a fresh read answered keeps nothing either: the fresh answer is the later look', async () => {
    const { adapter, answers } = held();
    const plain = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const fresh = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](lines(STATUS_33('[0,0][1080,66]', 'false')));
    expect((await fresh).statusBand).toBeUndefined();
    answers[0](lines(STATUS_33('[0,0][1080,66]')));
    expect((await plain).statusBand).toBe(66);
    expect((await adapter.viewport()).statusBand).toBeUndefined();
    expect(answers).toHaveLength(2);
  });

  // A100 review: an epoch that every fresh read moved let the later of two fresh reads, failing fast, take the
  // earlier one's answer with it — kept nothing, so the band was read as none.
  it('of two overlapping fresh reads, the earlier one\'s answer is kept when the later one FAILS FAST', async () => {
    const { adapter, answers } = held();
    const first = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0](lines(STATUS_33('[0,0][1080,66]', 'false')));
    expect((await first).statusBand).toBeUndefined(); // kept: no band
    const f1 = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    const f2 = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[1](lines(STATUS_33('[0,0][1080,66]')));
    expect((await f1).statusBand).toBe(66);
    answers[2](execErrorLikeExec('adb shell dumpsys window displays', 1, 'error: closed'));
    expect((await f2).statusBand).toBeUndefined(); // its own caller fails open
    expect((await adapter.viewport()).statusBand).toBe(66); // F1's answer, no read
    expect(answers).toHaveLength(3);
  });

  it('of two overlapping fresh reads that both answer, the later one is kept whichever lands first', async () => {
    const { adapter, answers } = held();
    const f1 = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const f2 = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](lines(STATUS_33('[0,0][1080,66]', 'false')));
    answers[0](lines(STATUS_33('[0,0][1080,66]')));
    expect((await f1).statusBand).toBe(66);
    expect((await f2).statusBand).toBeUndefined();
    expect((await adapter.viewport()).statusBand).toBeUndefined();
    expect(answers).toHaveLength(2);
  });

  // A100: the link may open another app, which may show the bar or hide it — as a launch's does.
  it('openDeepLink drops the band like launch: the next viewport() reads it again, and a read in flight keeps nothing', async () => {
    const { adapter, answers } = held();
    const first = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0](lines(STATUS_33('[0,0][1080,66]')));
    expect((await first).statusBand).toBe(66);
    const inFlight = adapter.viewport({ fresh: true });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    await adapter.openDeepLink('lab://player');
    answers[1](lines(STATUS_33('[0,0][1080,66]'))); // the bar before the link, answered after it
    expect((await inFlight).statusBand).toBe(66);
    const after = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2](lines(STATUS_33('[0,0][1080,66]', 'false')));
    expect((await after).statusBand).toBeUndefined();
  });

  it('a link Android REFUSES drops the band too: the next viewport() reads it again', async () => {
    const { adapter, answers } = held('Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=lab://nothing/... }\n');
    const first = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0](lines(STATUS_33('[0,0][1080,66]')));
    expect((await first).statusBand).toBe(66);
    await expect(adapter.openDeepLink('lab://nothing')).rejects.toThrow(/Android opened nothing for lab:\/\/nothing/);
    const after = adapter.viewport();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](lines(STATUS_33('[0,0][1080,66]', 'false')));
    expect((await after).statusBand).toBeUndefined();
  });

  it('concurrent viewport() calls share one band read', async () => {
    const { adapter, reads } = scripted(() => lines(STATUS_36('[0,0][1080,66]')));
    const screens = await Promise.all([adapter.viewport(), adapter.viewport(), adapter.viewport()]);
    expect(screens.map((sc) => sc.statusBand)).toEqual([66, 66, 66]);
    expect(reads).toHaveLength(1);
  });

  it.each([
    ['adb exits non-zero', execErrorLikeExec('adb shell dumpsys window displays', 1, "error: device 'emulator-5554' not found")],
    ['the call times out', execErrorLikeExec('adb shell dumpsys window displays', null, '', { timedOut: true })],
  ])('a failing band read does not fail the screen — %s → the size, no band', async (_name, failure) => {
    const fn: ExecFn = async (cmd, args) => {
      if ([cmd, ...args].join(' ').endsWith('wm size')) return { stdout: Buffer.from('Physical size: 1080x2220\n'), stderr: '' };
      throw failure;
    };
    expect(await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).viewport()).toEqual({ width: 1080, height: 2220, windowsBesideSystemBars: true });
  });
});

/**
 * The navigation bar's band (judged as the bottom system band, ui-tree/standing.ts#systemBands; mp-native draws
 * edge-to-edge, and its rows lie in 2154–2220 under the bar on the measured 1080x2220 emulator): read out of the same
 * `dumpsys window displays` call as the status band — its TOP, of a visible full-width frame that ends at the bottom
 * of the display the dump describes (`DisplayFrames w=… h=… r=0`).
 */
describe('AndroidAdapter.viewport — the navigation band beside the status band, out of the same read', () => {
  const NAV_33 = (frame: string, visible = 'true') => `        InsetsSource type=ITYPE_NAVIGATION_BAR frame=${frame} visible=${visible} insetsRoundedCornerFrame=false`;
  const STATUS_33 = '        InsetsSource type=ITYPE_STATUS_BAR frame=[0,0][1080,66] visible=true insetsRoundedCornerFrame=false';
  const FRAMES = (w = 1080, h = 2220, r = 0) => `  DisplayFrames w=${w} h=${h} r=${r}`;
  /** One display: its DisplayFrames line (default the measured 1080x2220, unrotated), then its InsetsState entries. */
  const display = (frames: string, ...l: string[]) => `${frames}\n    mInsetsState:\n${l.join('\n')}\n    InsetsSourceProviders:\n`;
  const lines = (...l: string[]) => display(FRAMES(), ...l);

  it('viewport reports it beside the status band, out of the one `dumpsys window displays` call, memoized with it', async () => {
    const calls: string[] = [];
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      calls.push(full);
      return { stdout: Buffer.from(full.endsWith('wm size') ? 'Physical size: 1080x2220\n' : lines(STATUS_33, NAV_33('[0,2154][1080,2220]'))), stderr: '' };
    };
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    const screen = { width: 1080, height: 2220, windowsBesideSystemBars: true, statusBand: 66, navigationBand: 2154 };
    expect(await adapter.viewport()).toEqual(screen);
    expect(await adapter.viewport()).toEqual(screen);
    expect(calls).toEqual(['adb -s emulator-5554 shell wm size', 'adb -s emulator-5554 shell dumpsys window displays']);
  });

  it('viewport on a 1080x2280 display whose dump puts the bar\'s bottom at 2220: no band — the display\'s own height decides', async () => {
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      return { stdout: Buffer.from(full.endsWith('wm size') ? 'Physical size: 1080x2280\n' : display(FRAMES(1080, 2280), STATUS_33, NAV_33('[0,2154][1080,2220]'))), stderr: '' };
    };
    expect(await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).viewport()).toEqual({ width: 1080, height: 2280, windowsBesideSystemBars: true, statusBand: 66 });
  });
});

describe('AndroidAdapter.keyboard.witness — the input method\'s own word, asked before a keyboard back', () => {
  it('is exactly one adb call, filtered on the device, with its own 2 s budget', async () => {
    const calls: { cmd: string; args: string[]; timeoutMs?: number }[] = [];
    const fn: ExecFn = async (cmd, args, opts) => {
      calls.push({ cmd, args, timeoutMs: opts?.timeoutMs });
      return { stdout: Buffer.from(INPUT_SHOWN_LINE(true)), stderr: '' };
    };
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).keyboard.witness()).resolves.toBe('shown');
    expect(calls).toEqual([
      // ONE argument after `shell`: the device's sh runs the pipe; -w matches the name as a whole word.
      { cmd: 'adb', args: ['-s', 'emulator-5554', 'shell', 'dumpsys input_method | grep -m1 -w mInputShown'], timeoutMs: 2_000 },
    ]);
  });

  it('is NOT memoized: two calls are two queries, and the second answer is the device\'s new one', async () => {
    const outputs = [INPUT_SHOWN_LINE(false), INPUT_SHOWN_LINE(true)];
    let n = 0;
    const fn: ExecFn = async () => ({ stdout: Buffer.from(outputs[n++]), stderr: '' });
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    expect([await adapter.keyboard.witness(), await adapter.keyboard.witness()]).toEqual(['hidden', 'shown']);
    expect(n).toBe(2);
  });

  it.each([
    ['grep finds no line (exit 1 — an Android that does not print mInputShown)', execErrorLikeExec('adb shell dumpsys input_method | grep -m1 mInputShown', 1, '')],
    ['adb exits non-zero', execErrorLikeExec('adb shell …', 1, "error: device 'emulator-5554' not found")],
    ['the call times out', execErrorLikeExec('adb shell …', null, '', { timedOut: true })],
    ['adb cannot be spawned', new Error('spawn adb ENOENT')],
  ])('a failing call does not throw — %s → unknown', async (_name, failure) => {
    const fn: ExecFn = async () => {
      throw failure;
    };
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).keyboard.witness()).resolves.toBe('unknown');
  });
});

/**
 * The panels beyond a shown band: the keyboard window's touchable region with
 * the input method's word, one adb call (2026-10-08, the floating-Gboard
 * device check — docs/bugs/2026-10-05-android-floating-gboard-keyboard.md),
 * judged behind the oracle by src/adapters/android-wm.ts#panelsBeyond (its
 * rules' cases: tests/adapters/android-wm.test.ts), each refusal said once on
 * stderr per adapter (A151).
 */
describe('AndroidAdapter.keyboard.panels — the IME window\'s touchable region beside a shown band, read with mInputShown and judged', () => {
  afterEach(() => vi.restoreAllMocks());
  const notices = () => vi.spyOn(console, 'error').mockImplementation(() => {});
  const answering = (out: string) => new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: async () => ({ stdout: Buffer.from(out), stderr: '' }) });
  const line = (region: string, band: string, clause: string, judged = 'no panel of it is') =>
    `averi: the soft keyboard window's touchable ${region} beside its band ${band} — ${clause}, so ${judged} judged as covered ` +
    '(docs/bugs/2026-10-05-android-floating-gboard-keyboard.md)';
  const DOCKED_BAND = { x: 0, y: 1398, width: 1080, height: 822 };
  const FLOATING_REGION = '  touchable region=SkRegion((359,1269,1040,1912)(0,2088,1080,2220))\n';

  it('is exactly one adb call — the witness\'s filtered read, then the region\'s, on the device — with a 2 s budget: the floating panel, admitted whole, nothing said', async () => {
    const said = notices();
    const calls: { cmd: string; args: string[]; timeoutMs?: number }[] = [];
    const fn: ExecFn = async (cmd, args, opts) => {
      calls.push({ cmd, args, timeoutMs: opts?.timeoutMs });
      return { stdout: Buffer.from(GBOARD.floating.touchable), stderr: '' };
    };
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).keyboard.panels(GBOARD_STRIP)).resolves.toStrictEqual({
      panels: [GBOARD_PANEL],
      whole: true,
      witness: 'shown',
    });
    expect(calls).toEqual([
      {
        cmd: 'adb',
        args: ['-s', 'emulator-5554', 'shell', "dumpsys input_method | grep -m1 -w mInputShown; dumpsys window InputMethod | grep -F 'touchable region='; true"],
        timeoutMs: 2_000,
      },
    ]);
    expect(said).not.toHaveBeenCalled();
  });

  it('docked: the region IS the band — no panel, whole, nothing said', async () => {
    const said = notices();
    await expect(answering(GBOARD.docked.touchable).keyboard.panels(DOCKED_BAND)).resolves.toStrictEqual({ panels: [], whole: true, witness: 'shown' });
    expect(said).not.toHaveBeenCalled();
  });

  it.each([
    ['the input method says hidden', INPUT_SHOWN_LINE(false) + FLOATING_REGION, GBOARD_STRIP, { panels: [], whole: false, witness: 'hidden' }, line('region 359,1269 681x643 + 0,2088 1080x132', '0,2088 1080x132', 'the input method said hidden in the same call')],
    ['the region alone, no witness in it', FLOATING_REGION, GBOARD_STRIP, { panels: [], whole: false, witness: 'unknown' }, line('region 359,1269 681x643 + 0,2088 1080x132', '0,2088 1080x132', 'the input method said unknown in the same call')],
    ['the stale landscape region beside a docked band', INPUT_SHOWN_LINE(true) + '  touchable region=SkRegion((0,948,2220,1080))\n', DOCKED_BAND, { panels: [], whole: false, witness: 'shown' }, line('region 0,948 2220x132', '0,1398 1080x822', 'no rect of it is the band')],
    ['a strip one pixel off', GBOARD.floating.touchable, { ...GBOARD_STRIP, y: 2089, height: 131 }, { panels: [], whole: false, witness: 'shown' }, line('region 359,1269 681x643 + 0,2088 1080x132', '0,2089 1080x131', 'no rect of it is the band')],
    [
      'a rect off the band\'s screen dropped, the panel kept',
      INPUT_SHOWN_LINE(true) + '  touchable region=SkRegion((359,1269,1040,1912)(0,948,2220,1080)(0,2088,1080,2220))\n',
      GBOARD_STRIP,
      { panels: [GBOARD_PANEL], whole: false, witness: 'shown' },
      line('region 359,1269 681x643 + 0,948 2220x132 + 0,2088 1080x132', '0,2088 1080x132', '1 of its rects lie outside the screen the band spans, or have no area', 'only part of it is'),
    ],
    ['the witness without a region (shown: the call ran)', INPUT_SHOWN_LINE(true), GBOARD_STRIP, { panels: [], whole: false, witness: 'shown' }, line('region', '0,2088 1080x132', 'the region could not be read')],
  ])('refused — %s: the answer says what was admitted, and the one stderr line says why', async (_name, out, band, answer, notice) => {
    const said = notices();
    await expect(answering(out).keyboard.panels(band)).resolves.toStrictEqual(answer);
    expect(said.mock.calls).toEqual([[notice]]);
  });

  it('the witness hidden without a region: nothing to judge, nothing said', async () => {
    const said = notices();
    await expect(answering(INPUT_SHOWN_LINE(false)).keyboard.panels(GBOARD_STRIP)).resolves.toStrictEqual({ panels: [], whole: true, witness: 'hidden' });
    expect(said).not.toHaveBeenCalled();
  });

  it('each distinct notice once per ADAPTER: the same adapter asked again says nothing new, a second adapter says it again — and an admitted panel says nothing', async () => {
    const said = notices();
    let out = INPUT_SHOWN_LINE(false) + FLOATING_REGION;
    const exec: ExecFn = async () => ({ stdout: Buffer.from(out), stderr: '' });
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec });
    await adapter.keyboard.panels(GBOARD_STRIP);
    await adapter.keyboard.panels(GBOARD_STRIP);
    expect(said).toHaveBeenCalledTimes(1);
    out = GBOARD.floating.touchable;
    await expect(adapter.keyboard.panels(GBOARD_STRIP)).resolves.toStrictEqual({ panels: [GBOARD_PANEL], whole: true, witness: 'shown' });
    expect(said).toHaveBeenCalledTimes(1);
    out = INPUT_SHOWN_LINE(true);
    await adapter.keyboard.panels(GBOARD_STRIP); // another line: said
    expect(said).toHaveBeenCalledTimes(2);
    out = INPUT_SHOWN_LINE(false) + FLOATING_REGION;
    await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec }).keyboard.panels(GBOARD_STRIP);
    expect(said).toHaveBeenCalledTimes(3);
    expect(said.mock.calls[2]).toEqual(said.mock.calls[0]);
  });

  it.each([
    ['adb exits non-zero', execErrorLikeExec('adb shell …', 1, "error: device 'emulator-5554' not found")],
    ['the call times out', execErrorLikeExec('adb shell …', null, '', { timedOut: true })],
    ['adb cannot be spawned', new Error('spawn adb ENOENT')],
  ])('a failing call does not throw — %s → no panel, whole (nothing learned, nothing refused), the witness unknown, nothing said', async (_name, failure) => {
    const said = notices();
    const fn: ExecFn = async () => {
      throw failure;
    };
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).keyboard.panels(GBOARD_STRIP)).resolves.toStrictEqual({ panels: [], whole: true, witness: 'unknown' });
    expect(said).not.toHaveBeenCalled();
  });
});

/**
 * `adb exec-out` exits 0 with whatever the guest wrote (2026-10-08,
 * adapters/screenshot-bytes.ts): an empty or non-PNG capture is a transport
 * error naming the device and the command, never bytes handed upward — the
 * stability wait would have read two empty captures as a settled frame.
 * That is the fallback's check (D19): the capture is `screencap 2>/dev/null | gzip -1`
 * first, and `-p` only on a device that refuses the raw path (no gzip).
 */
describe('AndroidAdapter.screenshot — the bytes are a PNG or the call fails', () => {
  const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const RAW = 'adb -s emulator-5554 exec-out screencap 2>/dev/null | gzip -1';
  const PNG = 'adb -s emulator-5554 exec-out screencap -p';
  /** The shell's answer on a device without gzip: the raw path is refused, `-p` captures. */
  const NO_GZIP = '/system/bin/sh: gzip: inaccessible or not found\n';

  it('passes a capture that starts with the PNG signature through unchanged', async () => {
    const { fn, calls } = fakeExec({ [RAW]: NO_GZIP, [PNG]: PNG_HEAD });
    const shot = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).screenshot();
    expect(shot.equals(PNG_HEAD)).toBe(true);
    expect(calls).toEqual([RAW, PNG]);
  });

  it('the signature alone — exactly 8 bytes — is enough; 7 of them is not', async () => {
    const signature = PNG_HEAD.subarray(0, 8);
    const { fn } = fakeExec({ [RAW]: NO_GZIP, [PNG]: signature });
    expect((await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).screenshot()).equals(signature)).toBe(true);
    const short = fakeExec({ [RAW]: NO_GZIP, [PNG]: signature.subarray(0, 7) });
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: short.fn }).screenshot()).rejects.toThrow(/returned 7 bytes starting ".PNG/);
  });

  it('an empty capture (exit 0, no bytes) is a transport error naming the device and the command', async () => {
    const { fn } = fakeExec({ [RAW]: NO_GZIP, [PNG]: Buffer.alloc(0) });
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).screenshot()).rejects.toThrow(
      '`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG, though the ' +
        'command reported success: the device transport failed (a dying or hung emulator / simulator), not the app\'s ' +
        'screen. Re-check `adb devices` and retry; if it repeats, the emulator, not the app, needs attention.',
    );
  });

  it('text on stdout (`Killed`, the measured dying-guest shape) is refused too, quoting what came back', async () => {
    const { fn } = fakeExec({ [RAW]: 'Killed\n', [PNG]: 'Killed\n' });
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).screenshot()).rejects.toThrow(
      /^`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 7 bytes starting "Killed" — not a PNG/,
    );
  });
});

/**
 * D19 (docs/adr/0035-android-captures-raw-pixels.md): Android captures the raw frame, gzipped on the device, and
 * encodes a PNG on the host only for `screenshot()`. A device that refuses the raw path is captured with `-p` from
 * then on — but only once `-p` has shown the device alive.
 */
describe('AndroidAdapter.capture — the raw frame, `screencap -p` where the device refuses it', () => {
  const RAW = 'adb -s emulator-5554 exec-out screencap 2>/dev/null | gzip -1';
  const PNG = 'adb -s emulator-5554 exec-out screencap -p';
  const NO_GZIP = '/system/bin/sh: gzip: inaccessible or not found\n';
  const pixels = Buffer.from(Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 41) & 255));
  /** A 3x2 RGBA_8888 frame as `screencap 2>/dev/null | gzip -1` answers it: the API 28+ header, the pixels, gzipped. */
  const rawFrame = (format = 1): Buffer => {
    const head = Buffer.alloc(16);
    [3, 2, format, 1].forEach((v, i) => head.writeUInt32LE(v, i * 4));
    return gzipSync(Buffer.concat([head, pixels]));
  };
  /** What `screencap -p` would answer: some PNG of the frame (pngjs's — the bytes are passed on, never re-encoded). */
  const devicePng = Pngjs.sync.write(Object.assign(new Pngjs({ width: 3, height: 2 }), { data: pixels }));

  it('one exec-out, no file on the device: the pixels as they came', async () => {
    const { fn, calls } = fakeExec({ [RAW]: rawFrame() });
    const got = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).capture();
    expect(got).toEqual({ kind: 'rgba', image: { width: 3, height: 2, data: pixels } });
    expect(calls).toEqual([RAW]);
  });

  it('screenshot() is that capture encoded on the host: a PNG of the same pixels', async () => {
    const { fn, calls } = fakeExec({ [RAW]: rawFrame() });
    const png = await new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).screenshot();
    expect(decodePng(png)).toEqual({ width: 3, height: 2, data: pixels });
    expect(calls).toEqual([RAW]);
  });

  it("a device without gzip: `-p`'s PNG, as it is, every later capture straight to `-p`, and the pin said once", async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { fn, calls } = fakeExec({ [RAW]: NO_GZIP, [PNG]: devicePng });
      const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
      expect(await adapter.capture()).toEqual({ kind: 'png', bytes: devicePng });
      expect(await adapter.capture()).toEqual({ kind: 'png', bytes: devicePng });
      expect((await adapter.screenshot()).equals(devicePng)).toBe(true);
      expect(calls).toEqual([RAW, PNG, PNG, PNG]);
      expect(said.mock.calls).toEqual([
        [
          'averi: device emulator-5554: the device answered 48 bytes starting "/system/bin/sh: gzip: inaccessible or not found", ' +
            'not a gzip stream — captures with `screencap -p` from now on (slower: the device encodes a PNG)',
        ],
      ]);
    } finally {
      said.mockRestore();
    }
  });

  it('two captures refused at once: one pin, said once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { fn, calls } = fakeExec({ [RAW]: NO_GZIP, [PNG]: devicePng });
      const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
      await Promise.all([adapter.capture(), adapter.capture()]);
      expect(calls).toEqual([RAW, RAW, PNG, PNG]);
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
  });

  it('a pixel format other than RGBA_8888 is refused the same way', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { fn, calls } = fakeExec({ [RAW]: rawFrame(2), [PNG]: devicePng });
      const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
      expect(await adapter.capture()).toEqual({ kind: 'png', bytes: devicePng });
      await adapter.capture();
      expect(calls).toEqual([RAW, PNG, PNG]);
      expect(said).toHaveBeenCalledTimes(1);
      expect(said.mock.calls[0]![0]).toContain('screencap wrote pixel format 2, not RGBA_8888 (1)');
    } finally {
      said.mockRestore();
    }
  });

  it('any other answer that is not gzip, on a live device, costs that call a `-p` and pins nothing', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const answer of ["/system/bin/sh: can't fork: Try again\n", 'Killed\n', '\x1f', gzipSync(Buffer.alloc(0))]) {
        const raw = Buffer.isBuffer(answer) ? answer : Buffer.from(answer, 'latin1');
        const { fn, calls } = fakeExec({ [RAW]: raw, [PNG]: devicePng });
        const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
        expect(await adapter.capture()).toEqual({ kind: 'png', bytes: devicePng });
        expect(await adapter.capture()).toEqual({ kind: 'png', bytes: devicePng });
        expect(calls, JSON.stringify(answer)).toEqual([RAW, PNG, RAW, PNG]);
      }
      expect(said).not.toHaveBeenCalled();
    } finally {
      said.mockRestore();
    }
  });

  it('a refusal on a dying device is the `-p` transport error, and the raw path is tried again next time', async () => {
    const { fn, calls } = fakeExec({ [RAW]: 'Killed\n', [PNG]: Buffer.alloc(0) });
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    await expect(adapter.capture()).rejects.toThrow(/exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG/);
    await expect(adapter.capture()).rejects.toThrow(/returned 0 bytes/);
    expect(calls).toEqual([RAW, PNG, RAW, PNG]);
  });

  it("a failing screencap (an empty gzip stream: its words went to /dev/null) is told by `-p`: the device's own message", async () => {
    const { fn, calls } = fakeExec({ [RAW]: gzipSync(Buffer.alloc(0)), [PNG]: 'Capturing failed.\n' });
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).capture()).rejects.toThrow(
      /^`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 18 bytes starting "Capturing failed\." — not a PNG/,
    );
    expect(calls).toEqual([RAW, PNG]);
  });

  it('an empty raw answer is a transport error naming the raw command, with no `-p` after it', async () => {
    const { fn, calls } = fakeExec({ [RAW]: Buffer.alloc(0), [PNG]: devicePng });
    await expect(new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }).capture()).rejects.toThrow(
      "`adb -s emulator-5554 exec-out 'screencap 2>/dev/null | gzip -1'` on device emulator-5554 returned 0 bytes — not a screenshot, " +
        'though the command reported success: the device transport failed (a dying or hung emulator / simulator), ' +
        "not the app's screen. Re-check `adb devices` and retry; if it repeats, the emulator, not the app, needs attention.",
    );
    expect(calls).toEqual([RAW]);
  });
});

describe('a host path in the stderr the dump\'s diagnosis quotes leaves it (ADR 0043)', () => {
  const said = 'adb: cannot read /Users/lab/adb.log\n';

  it('the dump\'s own failure', async () => {
    const exec: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.endsWith('get-state')) return { stdout: Buffer.from('device\n'), stderr: '' };
      throw new ExecError({ command: full, exitCode: 1, stderr: said });
    };
    const reading = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec }).uiTree();
    await expect(reading).rejects.toThrow(/~\/adb\.log/);
    await expect(reading).rejects.not.toThrow(/\/Users\//);
  });

  it('get-state\'s failure', async () => {
    const exec: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.endsWith('get-state')) throw new ExecError({ command: full, exitCode: 1, stderr: said });
      return { stdout: Buffer.from('Killed'), stderr: '' };
    };
    const reading = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec }).uiTree();
    await expect(reading).rejects.toThrow(/adb get-state says "cannot read ~\/adb\.log"/);
  });
});

describe('a failed typing keeps its text out of the error (D70, A17, ADR 0043)', () => {
  it('each character is one call, which a whole-secret redaction could not match: the call declares it typed, and it stays out', async () => {
    const exec: ExecFn = async (cmd, args, opts) => {
      throw typingExecError(cmd, args, opts?.typed, 1, "adb: device 'emulator-9998' not found\n");
    };
    const typing = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-9998', exec }).typeText('h');
    await expect(typing).rejects.toThrow(/^Command failed \(exit 1\): adb -s emulator-9998 shell input text <typed text>\nadb: device 'emulator-9998' not found$/);
    await expect(typing).rejects.toMatchObject({ command: 'adb -s emulator-9998 shell input text <typed text>' });
  });
});

/**
 * The log window starts on the DEVICE's clock (A91): a start the host computed is wrong by however far the two clocks
 * have drifted (host sleep, a snapshot load, a phone set by hand), and a host running ahead skips the newest lines —
 * the crash appHealth was asked about. So the adapter sends the duration and the device's sh does the subtraction.
 */
describe('AndroidAdapter.logs — the last N seconds by the device clock', () => {
  const LINE = 'logcat -d -T "$(($(date +%s) - 60)).000"';

  function recording() {
    const argvs: string[][] = [];
    const fn: ExecFn = async (_cmd, args) => {
      argvs.push(args);
      return { stdout: Buffer.from('a\n\nb\n'), stderr: '' };
    };
    return { fn, argvs };
  }

  it('one adb call, the subtraction sent as ONE shell word for the device sh to expand — never the host\'s', async () => {
    const { fn, argvs } = recording();
    expect(await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).logs(60)).toEqual(['a', 'b']);
    expect(argvs).toEqual([['-s', 'e', 'shell', LINE]]);
  });

  it('the same command whatever the host clock says', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const sent: string[][] = [];
      for (const now of [0, Date.UTC(2026, 11, 1), Date.UTC(2031, 0, 1)]) {
        vi.setSystemTime(now);
        const { fn, argvs } = recording();
        await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).logs(60);
        sent.push(...argvs);
      }
      expect(sent).toEqual([0, 1, 2].map(() => ['-s', 'e', 'shell', LINE]));
    } finally {
      vi.useRealTimers();
    }
  });

  // logcat reads a bare number after -T as a line COUNT ("count is pure numerical, time is … 'sssss.mmm…'", logcat
  // -h); measured on emulator-5554, API 33: `-T <epoch>` dumped all 43,364 lines since boot, `-T <epoch>.000` the 333
  // of the last minute. The `.000` makes the device's number a time.
  it('the device sh turns the line into `logcat -d -T <device epoch − N>.000`', async () => {
    const { fn, argvs } = recording();
    await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).logs(60);
    const device = spawnSync('/bin/sh', ['-c', `date() { echo 1796163014; }\nlogcat() { printf '%s\\n' "$@"; }\n${argvs[0][3]}`], {
      env: { PATH: '/nonexistent-averi' },
    });
    expect({ stdout: device.stdout.toString(), stderr: device.stderr.toString() }).toEqual({
      stdout: '-d\n-T\n1796162954.000\n',
      stderr: '',
    });
  });

  it('a part of a second reads one whole second more, so the window is never shorter than asked; 0 is 0', async () => {
    const sent: string[] = [];
    for (const n of [0.25, 0]) {
      const { fn, argvs } = recording();
      await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).logs(n);
      sent.push(argvs[0][3]);
    }
    expect(sent).toEqual(['logcat -d -T "$(($(date +%s) - 1)).000"', 'logcat -d -T "$(($(date +%s) - 0)).000"']);
  });

  // mksh's arithmetic is 32-bit: measured on emulator-5554, API 33, `echo $((2147483647 + 1))` printed -2147483648. A
  // look back past LOGS_MAX_BACK_SECONDS ("everything") is cut to it on the host, never wrapped on the device.
  it('a look back past LOGS_MAX_BACK_SECONDS is cut to it: below the 32-bit wrap, a start after the epoch', async () => {
    expect(LOGS_MAX_BACK_SECONDS).toBeLessThan(2 ** 31);
    for (const n of [LOGS_MAX_BACK_SECONDS, 3e9, 1e21, Number.POSITIVE_INFINITY]) {
      const { fn, argvs } = recording();
      await new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).logs(n);
      expect(argvs[0][3]).toBe('logcat -d -T "$(($(date +%s) - 1000000000)).000"');
    }
  });

  it('a duration below 0, or not a number, never reaches the device line', async () => {
    for (const bad of [-1, -1.5, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const { fn, argvs } = recording();
      await expect(new AndroidAdapter({ drawnOverStrip, serial: 'e', exec: fn }).logs(bad)).rejects.toThrow(RangeError);
      expect(argvs).toEqual([]);
    }
  });
});

describe('AndroidAdapter.sideGestureInsets — a raw swipe\'s back-gesture note: the kept read decides, a fresh peek confirms, nothing kept (A228)', () => {
  const threeButton = () => readFile(new URL('../fixtures/truth/android-averi_lab-api33/bands-three-button.displays.txt', import.meta.url), 'utf8');
  const turned = (dump: string) => dump.replace('DisplayFrames w=1080 h=2220 r=0', 'DisplayFrames w=2220 h=1080 r=1');
  const drag = (fx: number, fy: number, tx: number, ty: number) => ({ from: { x: fx, y: fy }, to: { x: tx, y: ty } });

  /** An adapter whose `dumpsys window displays` answers each call with the next of `dumps` (the last one repeated). */
  const adapterOf = (dumps: string[]) => {
    const calls: { full: string; timeoutMs?: number }[] = [];
    let at = 0;
    const fn: ExecFn = async (cmd, args, opts) => {
      const full = [cmd, ...args].join(' ');
      calls.push({ full, timeoutMs: opts?.timeoutMs });
      if (full.endsWith('wm size')) return { stdout: Buffer.from('Physical size: 1080x2220\n'), stderr: '' };
      const dump = dumps[Math.min(at++, dumps.length - 1)];
      return { stdout: Buffer.from(dump), stderr: '' };
    };
    return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn }), calls: () => calls.map((c) => c.full.replace('adb -s emulator-5554 shell ', '')), timeouts: () => calls.map((c) => c.timeoutMs) };
  };

  it('kept portrait bands, then a landscape peek: no inset, and the kept bands are untouched', async () => {
    const portrait = await dumpsys('api33-keyboard-hidden');
    const { adapter, calls } = adapterOf([portrait, turned(portrait)]);
    const before = await adapter.viewport();
    expect(await adapter.sideGestureInsets(drag(40, 500, 320, 500))).toStrictEqual({});
    expect(calls()).toEqual(['wm size', 'dumpsys window displays', 'dumpsys window displays']);
    expect(await adapter.viewport()).toEqual(before);
    expect(calls()).toHaveLength(3);
  });

  it('kept gesture insets, then a 3-button peek: no inset', async () => {
    const { adapter, calls } = adapterOf([await dumpsys('api33-keyboard-hidden'), await threeButton()]);
    await adapter.viewport();
    expect(await adapter.sideGestureInsets(drag(1040, 1150, 760, 1150))).toStrictEqual({});
    expect(calls()).toHaveLength(3);
  });

  it('no band kept and a sideways drag from the outer eighth: one peek under the 2 s budget, its insets — not kept', async () => {
    const { adapter, calls, timeouts } = adapterOf([await dumpsys('api33-keyboard-hidden')]);
    expect(await adapter.sideGestureInsets(drag(40, 1150, 320, 1150))).toStrictEqual({ left: 82, right: 998 });
    expect(calls()).toEqual(['wm size', 'dumpsys window displays']);
    expect(timeouts()[1]).toBe(2_000);
    await adapter.viewport(); // the bands' own read: the peek was not kept as one
    expect(calls()).toEqual(['wm size', 'dumpsys window displays', 'dumpsys window displays']);
  });

  it('a mid-screen swipe, or one from beside a kept inset: no adb call after the stroke', async () => {
    const { adapter, calls } = adapterOf([await dumpsys('api33-keyboard-hidden')]);
    await adapter.viewport();
    const n = calls().length;
    expect(await adapter.sideGestureInsets(drag(540, 1900, 540, 400))).toBeUndefined();
    expect(await adapter.sideGestureInsets(drag(100, 1150, 400, 1150))).toBeUndefined();
    expect(await adapter.sideGestureInsets(drag(1600, 540, 600, 540))).toBeUndefined(); // a landscape pager swipe: off the portrait box
    expect(calls()).toHaveLength(n);
  });

  it('a failed peek is no inset (no note), and keeps nothing', async () => {
    let failing = true;
    const fn: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.endsWith('wm size')) return { stdout: Buffer.from('Physical size: 1080x2220\n'), stderr: '' };
      if (failing) throw new Error('adb: device offline');
      return { stdout: Buffer.from(await dumpsys('api33-keyboard-hidden')), stderr: '' };
    };
    const adapter = new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec: fn });
    expect(await adapter.sideGestureInsets(drag(40, 1150, 320, 1150))).toBeUndefined();
    failing = false;
    expect(await adapter.viewport()).toMatchObject({ statusBand: 66, navigationBand: 2154 });
  });
});
