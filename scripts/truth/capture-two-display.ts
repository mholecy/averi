import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { shellQuote } from '../../src/adapters/adb-shell.js';
import { CHOOSER_FOCUS_COMMAND, FOCUSED_WINDOW_COMMAND, TOUCHABLE_COMMAND } from '../../src/adapters/android-wm.js';
import { monotonicNow } from '../../src/util/clock.js';
import { errorMessage } from '../../src/util/error-message.js';
import { isMain } from '../is-main.js';
import { AndroidLab, HOME_COMMAND, LAB_AVDS, pause } from './lab-device.js';

/**
 * The window manager's dumps on a device with a second display: an overlay set for the capture and put back after
 * (docs/adr/0041, its A35 amendment). node --import tsx scripts/truth/capture-two-display.ts --serial emulator-5554
 * --out <dir>
 */

const run = promisify(execFile);

const OVERLAY = '720x1280/320';
const SETTING = 'overlay_display_devices';
/** The clock on the overlay, not Settings: Settings would move its one task there. */
const SETTINGS = 'com.android.settings/.Settings';
const CLOCK = 'com.google.android.deskclock/com.android.deskclock.DeskClock';
const CLOCK_PACKAGE = CLOCK.split('/')[0];
const WAIT_MS = 15_000;

const READS: readonly { stem: string; line: string }[] = [
  { stem: 'dumpsys-window-displays', line: 'dumpsys window displays' },
  { stem: 'focused-window', line: FOCUSED_WINDOW_COMMAND },
  { stem: 'chooser-focus', line: CHOOSER_FOCUS_COMMAND },
  { stem: 'touchable', line: TOUCHABLE_COMMAND },
  { stem: 'dumpsys-display', line: 'dumpsys display' },
];

const shellOf = (serial: string) => async (line: string): Promise<string> => {
  const { stdout } = await run('adb', ['-s', serial, 'shell', line], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
};

const DISPLAY_HEADER = 'Display: mDisplayId=';
const displayBlocks = (dump: string): { id: number; block: string }[] =>
  dump.split(DISPLAY_HEADER).slice(1).map((block) => ({ id: Number.parseInt(block, 10), block }));
const displayBlock = (dump: string, id: number): string => displayBlocks(dump).find((d) => d.id === id)?.block ?? '';
const displayIds = (dump: string): number[] => displayBlocks(dump).map((d) => d.id);

const display0Focus = (dump: string): string =>
  displayBlock(dump, 0).split('\n').filter((l) => /mCurrentFocus=|mFocusedApp=/.test(l)).map((l) => l.trim()).join(' | ');

export async function waitFor<T>(what: string, read: () => Promise<T | undefined>): Promise<T> {
  const until = monotonicNow() + WAIT_MS;
  for (;;) {
    const v = await read();
    if (v !== undefined) return v;
    if (monotonicNow() > until) throw new Error(`timed out (${WAIT_MS} ms) waiting for ${what}`);
    await pause(500);
  }
}

async function capture(shell: (line: string) => Promise<string>, out: string, state: string, log: (s: string) => void): Promise<void> {
  for (const { stem, line } of READS) {
    const text = await shell(line);
    await writeFile(join(out, `${stem}-${state}.txt`), text);
    log(`  ${state} ${stem}: ${text.length} bytes`);
  }
}

const rootTasks = (list: string): { id: number; display: number }[] =>
  [...list.matchAll(/^RootTask id=(\d+) .*?displayId=(\d+) /gm)].map((m) => ({ id: Number(m[1]), display: Number(m[2]) }));

const focusedOn = (dump: string, id: number): string | undefined =>
  /mCurrentFocus=Window\{[0-9a-f]+ u\d+ ([^\s}]+)\}/.exec(displayBlock(dump, id))?.[1];

export async function main(argv: readonly string[]): Promise<number> {
  const arg = (name: string) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const serial = arg('--serial');
  const out = arg('--out');
  if (serial === undefined || out === undefined) {
    console.error('usage: capture-two-display.ts --serial <serial> --out <dir>');
    return 2;
  }
  try {
    await new AndroidLab(serial, { avds: LAB_AVDS }).guard();
  } catch (e) {
    console.error(errorMessage(e));
    return 1;
  }
  await mkdir(out, { recursive: true });
  const lines: string[] = [];
  const log = (s: string) => {
    lines.push(s);
    console.log(s);
  };
  const shell = shellOf(serial);
  const stacks = async () => (await shell("am stack list | grep -E '^RootTask|taskId='")).trimEnd();
  const sdk = (await shell('getprop ro.build.version.sdk')).trim();
  const before = (await shell(`settings get global ${SETTING}`)).trim();
  const focusBefore = display0Focus(await shell(CHOOSER_FOCUS_COMMAND));
  const tasksBefore = new Set(rootTasks(await shell('am stack list')).map((t) => t.id));
  const clockRan = (await shell(`pidof ${CLOCK_PACKAGE}; true`)).trim() !== '';
  const home = (await shell(HOME_COMMAND)).trim().split('\n').at(-1) ?? '';
  log(`${new Date().toISOString()} serial ${serial} sdk ${sdk}`);
  log(`before: ${SETTING}=${before}`);
  log(`before: display 0 focus: ${focusBefore}`);
  log(`before: HOME ${home}; root tasks:\n${await stacks()}`);
  if (displayIds(await shell('dumpsys window displays')).length !== 1) {
    log('refused: the device already has more than one display');
    await writeFile(join(out, 'capture.log.txt'), `${lines.join('\n')}\n`);
    return 1;
  }
  const removeNewTasks = async () => {
    for (const t of rootTasks(await shell('am stack list')).filter((x) => !tasksBefore.has(x.id))) {
      log(`restore: am stack remove ${t.id} (display ${t.display})`);
      await shell(`am stack remove ${t.id}`);
    }
  };
  let ok = true;
  try {
    await shell(`settings put global ${SETTING} ${shellQuote(OVERLAY)}`);
    const second = await waitFor('the overlay display in dumpsys window displays', async () =>
      displayIds(await shell('dumpsys window displays')).find((id) => id !== 0),
    );
    log(`overlay ${OVERLAY} up as display ${second}`);
    await pause(2000); // let the overlay's window and insets settle
    log('a: display 0 as found, nothing started');
    await capture(shell, out, 'a', log);

    const startOn = async (component: string, display: number) => {
      log(`am start -W --display ${display} -n ${component}`);
      log((await shell(`am start -W --display ${display} -n ${component}`)).trimEnd());
      const pkg = component.split('/')[0];
      await waitFor(`${pkg} focused on display ${display}`, async () =>
        focusedOn(await shell(CHOOSER_FOCUS_COMMAND), display)?.startsWith(`${pkg}/`) === true ? true : undefined,
      );
      await pause(1500);
    };
    log('b: Settings on display 0');
    await startOn(SETTINGS, 0);
    await capture(shell, out, 'b', log);
    log(`c: Settings on display 0, the clock on display ${second}`);
    await startOn(CLOCK, second);
    log(`c: root tasks:\n${await stacks()}`);
    await capture(shell, out, 'c', log);
  } catch (e) {
    ok = false;
    log(`capture failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    /** Each step its own try: a failed one must not skip putting the setting back. */
    const step = async (what: string, act: () => Promise<void>) => {
      try {
        await act();
      } catch (e) {
        ok = false;
        log(`RESTORE FAILED (${what}): ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    await step('the tasks the capture started', removeNewTasks);
    await step(`${SETTING} back to ${before}`, async () => {
      await shell(before === 'null' ? `settings delete global ${SETTING}` : `settings put global ${SETTING} ${shellQuote(before)}`);
      const after = (await shell(`settings get global ${SETTING}`)).trim();
      log(`after: ${SETTING}=${after} ${after === before ? '(as before)' : `(WAS ${before})`}`);
      if (after !== before) throw new Error(`reads ${after} — put ${SETTING} back to ${before} by hand`);
    });
    if (!clockRan) {
      await step(`am kill ${CLOCK_PACKAGE}`, async () => {
        log(`restore: am kill ${CLOCK_PACKAGE} (not running before)`);
        await shell(`am kill ${CLOCK_PACKAGE}`);
      });
    }
    let focusAfter: string | undefined;
    await step('display 0 as before', async () => {
      await waitFor('one display again', async () => ((displayIds(await shell('dumpsys window displays')).length === 1) ? true : undefined));
      await pause(1000);
      focusAfter = display0Focus(await shell(CHOOSER_FOCUS_COMMAND));
      if (
        focusAfter !== focusBefore &&
        focusAfter.includes('mFocusedApp=null') &&
        focusBefore.includes(`mFocusedApp=ActivityRecord{`) &&
        focusBefore.includes(home.split('/')[0])
      ) {
        // Once an overlay display is removed, display 0's mFocusedApp reads null until an activity next starts there;
        // HOME alone does not reset it (measured on API 33).
        log(`restore: display 0 focus is ${focusAfter}; refocus HOME through Settings`);
        await shell(`am start -W --display 0 -n ${SETTINGS}`);
        await pause(1000);
        await shell('input keyevent KEYCODE_HOME');
        await pause(1000);
        await removeNewTasks();
        await pause(1000);
        focusAfter = display0Focus(await shell(CHOOSER_FOCUS_COMMAND));
      }
    });
    await step('the readback: display 0 focus and root tasks', async () => {
      const focusNow = focusAfter ?? display0Focus(await shell(CHOOSER_FOCUS_COMMAND));
      const tasksAfter = new Set(rootTasks(await shell('am stack list')).map((t) => t.id));
      const sameTasks = tasksAfter.size === tasksBefore.size && [...tasksAfter].every((id) => tasksBefore.has(id));
      log(`after: display 0 focus: ${focusNow} ${focusNow === focusBefore ? '(as before)' : '(CHANGED)'}`);
      log(`after: root tasks ${sameTasks ? '(as before)' : '(CHANGED)'}:\n${await stacks()}`);
      if (focusNow !== focusBefore || !sameTasks) ok = false;
    });
    log(ok ? 'done' : 'FAILED');
    await writeFile(join(out, 'capture.log.txt'), `${lines.join('\n')}\n`);
  }
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
