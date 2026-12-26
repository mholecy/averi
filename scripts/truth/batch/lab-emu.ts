import { join } from 'node:path';
import { adbShellArgv } from '../../../src/adapters/adb-shell.js';
import { CHOOSER_FOCUS_COMMAND } from '../../../src/adapters/android-wm.js';
import {
  adbLine,
  checkHand,
  defaultHand,
  handlersArgv,
  LAB_PACKAGE,
  PREFERRED_ARGV,
  type HandBase,
  type PreferredRead,
} from '../chooser-readers.js';
import { AndroidLab, pause } from '../lab-device.js';
import { markDirty, type Putback, type WindowSpec } from './abort.js';
import { execOf, type Call, type CallResult, type Run } from './bounded.js';
import { nodeFs, type BatchFs } from './io.js';
import { stateOf } from './run-dir.js';
import {
  cellsHand,
  CHECK_EXIT,
  CHECK_OUTCOME,
  CLIPBOARD_ARGV,
  checkExit,
  checkLine,
  checkWhy,
  chooserOf,
  CLEANUP_LABEL,
  focusOf,
  handlersOf,
  installedOf,
  missingHand,
  preferredOf,
  ROLE_HOLDERS_ARGV,
  stateFileHand,
  stateHand,
  safeTap,
  shellReadOf,
  treeOf,
  unknownInstallHand,
  unreachableOf,
  type AcceptedEntry,
  type CheckExit,
  type FocusRead,
  type Installed,
  type ShellRead,
  type TapRefusal,
  type TapTarget,
} from './lab-chooser.js';
import { exitText, failedCall, firstLineOf, messageOf, nameInLine, verdictLine, type Verdict } from './words.js';
import type { Point } from '../../../src/adapters/types.js';

export const UNZIP_SECS = 30;
export const SETTLE_MS = 1000;
export const MAX_BACKS = 3;
export const CELLS_ENTRY = 'assets/cells.json';

export class LabEmu {
  private constructor(
    readonly serial: string,
    readonly run: Run,
    readonly fs: BatchFs,
    readonly settle: (ms: number) => Promise<unknown>,
  ) {}

  static async open(
    serial: string,
    run: Run,
    opts: { fs?: BatchFs; settle?: (ms: number) => Promise<unknown> } = {},
  ): Promise<{ ok: true; emu: LabEmu } | { ok: false; why: string }> {
    try {
      await new AndroidLab(serial, { exec: execOf(run) }).guard();
      return { ok: true, emu: new LabEmu(serial, run, opts.fs ?? nodeFs, opts.settle ?? pause) };
    } catch (e) {
      return { ok: false, why: `the lab guard refused ${nameInLine(serial)} (nothing was done to it): ${firstLineOf(messageOf(e))}` };
    }
  }

  using(run: Run): LabEmu {
    return new LabEmu(this.serial, run, this.fs, this.settle);
  }

  adb(words: readonly string[], call?: Call): Promise<CallResult> {
    return this.run('adb', ['-s', this.serial, ...words], call);
  }

  shell(argv: readonly string[]): Promise<CallResult> {
    return this.run('adb', adbShellArgv(this.serial, argv));
  }

  /** One word: a pipe in it reaches the device's sh. */
  rawShell(command: string): Promise<CallResult> {
    return this.run('adb', ['-s', this.serial, 'shell', command]);
  }

  async key(code: 'KEYCODE_BACK' | 'KEYCODE_HOME'): Promise<void> {
    await this.shell(['input', 'keyevent', code]);
    await this.settle(SETTLE_MS);
  }
}

export interface Check {
  exit: CheckExit;
  focus: FocusRead;
  preferred: PreferredRead;
  line: string;
}

export async function readCheck(emu: LabEmu, accepted: readonly AcceptedEntry[]): Promise<Check> {
  const focus = focusOf(await emu.rawShell(CHOOSER_FOCUS_COMMAND));
  const preferred = preferredOf(await emu.shell(PREFERRED_ARGV));
  return { exit: checkExit(focus, preferred, accepted), focus, preferred, line: checkLine(focus, preferred, accepted) };
}

async function checkAfterDismissal(emu: LabEmu, accepted: readonly AcceptedEntry[]): Promise<Check> {
  const first = await readCheck(emu, accepted);
  if (first.exit !== CHECK_EXIT.chooser) return first;
  await dismissChooser(emu);
  return readCheck(emu, accepted);
}

export async function dismissChooser(emu: LabEmu): Promise<{ backs: number }> {
  let backs = 0;
  const chooserUp = async () => chooserOf(focusOf(await emu.rawShell(CHOOSER_FOCUS_COMMAND))) !== undefined;
  while (backs < MAX_BACKS && (await chooserUp())) {
    await emu.key('KEYCODE_BACK');
    backs++;
  }
  await emu.key('KEYCODE_HOME');
  return { backs };
}

export async function unreachable(emu: LabEmu): Promise<string | undefined> {
  return unreachableOf(await emu.adb(['get-state']));
}

export async function labInstalled(emu: LabEmu, pkg = LAB_PACKAGE): Promise<Installed> {
  const why = await unreachable(emu);
  if (why !== undefined) return { state: 'unknown', why };
  return installedOf(await emu.shell(['pm', 'path', pkg]));
}

/** API 33 answers `Unknown command`, which reads as unread. */
export async function readRoleHolders(emu: LabEmu): Promise<ShellRead> {
  return shellReadOf(await emu.shell(ROLE_HOLDERS_ARGV));
}

/**
 * API 33's clipboard service has no shell implementation (its help says so and exits 0): unread there, never unchanged.
 */
export async function readClipboard(emu: LabEmu): Promise<ShellRead> {
  return shellReadOf(await emu.shell(CLIPBOARD_ARGV));
}

export async function handlers(emu: LabEmu, url: string): Promise<number | { why: string }> {
  return handlersOf(await emu.shell(handlersArgv(url)));
}

export type Tapped = { tapped: true; point: Point; why: string } | { tapped: false; refusal: TapRefusal | 'no-tree' | 'not-sent'; why: string };

/** Taps only where safeTap allows: a tap on "Always" would leave a default on the device. */
export async function tapSafely(emu: LabEmu, target: TapTarget, at?: Point): Promise<Tapped> {
  const dump = await emu.adb(['exec-out', 'uiautomator', 'dump', '/dev/tty']);
  if (failedCall(dump)) return { tapped: false, refusal: 'no-tree', why: `uiautomator dump: ${exitText(dump)}` };
  const tree = treeOf(dump.out);
  if ('why' in tree) return { tapped: false, refusal: 'no-tree', why: tree.why };
  const guard = safeTap(tree, target, at);
  if (!guard.ok) return { tapped: false, refusal: guard.refusal, why: guard.why };
  const sent = await emu.shell(['input', 'tap', String(guard.point.x), String(guard.point.y)]);
  if (failedCall(sent)) return { tapped: false, refusal: 'not-sent', why: `input tap: ${exitText(sent)}` };
  return { tapped: true, point: guard.point, why: guard.why };
}

export interface ReinstallProgress {
  step: 'not started' | 'started' | 'proven';
}
export const reinstallProgress = (): ReinstallProgress => ({ step: 'not started' });

export interface StateRestore {
  restore(run: Run): Promise<Putback>;
  command: string;
  stateCommand?: string;
}

export interface LabOptions {
  apk: string;
  catalog: string;
  dir: string;
  accepted: readonly AcceptedEntry[];
  progress: ReinstallProgress;
  putBack?: StateRestore;
}

export interface ReinstallOptions extends LabOptions {
  stateFile: string;
}

export type Reinstalled = { ok: true; how: string; check: Check } | { ok: false; why: string; hand: string[] };

const handBaseOf = (emu: LabEmu, o: LabOptions): HandBase => ({ serial: emu.serial, apk: o.apk, then: o.putBack?.command ?? adbLine(emu.serial, ['shell', ...PREFERRED_ARGV]) });

const stateHandOf = (p: Putback & { ok: false }, putBack: StateRestore): string[] => {
  const own = p.hand ?? [];
  return own.length > 0 ? [...own] : [stateHand(putBack.command)];
};

export function freshApkOf(fs: BatchFs, dir: string): string {
  if (!fs.exists(join(dir, 'reinstalled.apk'))) return join(dir, 'reinstalled.apk');
  let n = 2;
  while (fs.exists(join(dir, `reinstalled-${n}.apk`))) n++;
  return join(dir, `reinstalled-${n}.apk`);
}

/**
 * The state file is marked dirty before the uninstall, and the state put back only once the installed APK's cells.json
 * and --check are proven: it never reads clean before the proof.
 */
export async function clearLabEntry(emu: LabEmu, o: ReinstallOptions): Promise<Reinstalled> {
  const { fs } = emu;
  const base = handBaseOf(emu, o);
  const nothingDone = (why: string, hand = defaultHand(base)): Reinstalled => ({ ok: false, why: `${why} — nothing done`, hand: [hand] });
  if (!fs.exists(o.apk)) return nothingDone(`no pulled APK at ${nameInLine(o.apk)} to reinstall`);
  const catalog = fs.read(o.catalog);
  if (catalog === undefined) return nothingDone(`the catalog ${nameInLine(o.catalog)} cannot be read, so a reinstall could not be proven`);
  let marked: string;
  try {
    marked = markDirty(fs, o.stateFile);
  } catch (e) {
    marked = firstLineOf(messageOf(e));
  }
  if (marked !== 'marked') return nothingDone(`the state file ${nameInLine(o.stateFile)} cannot be marked dirty (${marked})`, stateFileHand(base, o.stateFile, marked, o.putBack?.stateCommand));
  await dismissChooser(emu);
  o.progress.step = 'started';
  const notProven = (why: string, installed: Installed, hand: string): Reinstalled => ({ ok: false, why: `the reinstall not proven: ${why}; ${installedText(installed)}`, hand: [hand] });
  const uninstalled = await emu.adb(['uninstall', LAB_PACKAGE]);
  if (failedCall(uninstalled)) {
    const installed = await labInstalled(emu);
    return notProven(`the uninstall failed (${exitText(uninstalled)})`, installed, installed.state === 'installed' ? defaultHand(base) : installHandOf(base, installed));
  }
  const installCall = await emu.adb(['install', o.apk]);
  const installed = await labInstalled(emu);
  if (installed.state !== 'installed') return notProven(`after the install (${failedCall(installCall) ? exitText(installCall) : 'exit 0'})`, installed, installHandOf(base, installed));
  const cells = await provenCells(emu, installed.path, catalog, o);
  if (cells !== undefined) return notProven(cells, installed, cellsHand(base, o.catalog, cells));
  const check = await checkAfterDismissal(emu, o.accepted);
  const outcome = CHECK_OUTCOME[check.exit];
  if (!outcome.proven) return notProven(`after the reinstall, ${check.line}`, installed, outcome.hand(base)[0]);
  o.progress.step = 'proven';
  const how = `uninstalled and reinstalled from ${nameInLine(o.apk)} (pm path ${installed.path}; its ${CELLS_ENTRY} the catalog's); ${check.line}`;
  if (o.putBack === undefined) return { ok: true, how, check };
  const back = await o.putBack.restore(emu.run);
  if (!back.ok) return { ok: false, why: `reinstalled and proven, but the lab's state not put back: ${back.why}`, hand: stateHandOf(back, o.putBack) };
  return { ok: true, how: `${how}; ${back.how}`, check };
}

const installedText = (i: Installed): string =>
  i.state === 'unknown' ? `whether the lab is installed is unknown (${i.why})` : i.state === 'missing' ? 'the lab is NOT installed' : 'the lab is installed';

const installHandOf = (b: HandBase, i: Exclude<Installed, { state: 'installed' }>): string => (i.state === 'unknown' ? unknownInstallHand(b) : missingHand(b));

async function provenCells(emu: LabEmu, devicePath: string, catalog: string, o: { catalog: string; dir: string }): Promise<string | undefined> {
  const local = freshApkOf(emu.fs, o.dir);
  const pulled = await emu.adb(['pull', devicePath, local]);
  if (failedCall(pulled) || !emu.fs.exists(local)) return `the reinstalled APK not pulled (${failedCall(pulled) ? exitText(pulled) : 'exit 0 but no file'})`;
  const cells = await emu.run('unzip', ['-p', local, CELLS_ENTRY], { secs: UNZIP_SECS });
  if (failedCall(cells)) return `${CELLS_ENTRY} not read from the reinstalled APK (unzip: ${exitText(cells)})`;
  return cells.out === catalog ? undefined : `the reinstalled APK's ${CELLS_ENTRY} is not the catalog's ${nameInLine(o.catalog)}`;
}

export interface Cleanup {
  verdict: Verdict;
  line: string;
  hand: string[];
  check: Check;
}

/**
 * A lab default is a FAIL even when the reinstall clears it: "Always" is never tapped, so it predates the batch or is a
 * defect.
 */
export async function cleanUp(emu: LabEmu, o: ReinstallOptions & { label?: string }): Promise<Cleanup> {
  const check = await checkAfterDismissal(emu, o.accepted);
  const outcome = CHECK_OUTCOME[check.exit];
  const words = outcome.words(checkWhy(check.focus, check.preferred, o.accepted));
  const done = (text: string, hand: string[]): Cleanup => ({ verdict: outcome.word, line: verdictLine(o.label ?? CLEANUP_LABEL, outcome.word, text), hand, check });
  if (check.exit !== CHECK_EXIT.leak) return done(words, outcome.hand(handBaseOf(emu, o)));
  const r = await clearLabEntry(emu, o);
  return r.ok ? done(`${words}; cleared: ${r.how}`, []) : done(`${words}; NOT cleared: ${r.why}`, r.hand);
}

export interface ChooserWindowOptions extends LabOptions {
  stateFile?: string;
  block?: string;
  cleanup?: string;
  secs?: number;
}

const unknownDuringReinstall = (b: HandBase, why: string): Putback => ({ ok: false, why: `interrupted during the reinstall: whether the lab is installed is unknown (${why})`, hand: [unknownInstallHand(b)] });

/** Its restore runs over the abort's detached Run, never the emulator's own: the abort has stopped that one. */
export function chooserWindow(emu: LabEmu, o: ChooserWindowOptions): WindowSpec {
  const base = handBaseOf(emu, o);
  return {
    async restore(run) {
      const lab = emu.using(run);
      const why = await unreachable(lab);
      if (why !== undefined) return o.progress.step === 'started' ? unknownDuringReinstall(base, why) : { ok: false, why: `adb unreachable, so nothing could be read or put back (${why})`, hand: [checkHand(base.serial)] };
      await dismissChooser(lab);
      if (o.progress.step === 'started') {
        const proof = await reinstalledProof(lab, o, base);
        if (proof !== undefined) return proof;
      }
      // Also when no reinstall started: the probe's restore undoes what the probe itself changed.
      let kept = '';
      if (o.putBack !== undefined) {
        if (o.stateFile !== undefined && stateOf(lab.fs, o.stateFile) === 'clean') kept = "; the probe's state file is clean: nothing to put back";
        else {
          const back = await o.putBack.restore(run);
          if (!back.ok) return { ...back, hand: stateHandOf(back, o.putBack) };
          if (o.progress.step === 'not started') kept = "; nothing was wiped; the probe's state put back";
        }
      }
      const check = await checkAfterDismissal(lab, o.accepted);
      const outcome = CHECK_OUTCOME[check.exit];
      const words = outcome.words(checkWhy(check.focus, check.preferred, o.accepted));
      if (outcome.proven) return { ok: true, how: `${words}${kept}`, ...(outcome.word === 'WARN' && { verdict: 'WARN' as const }) };
      return { ok: false, why: words, hand: outcome.hand(base), ...(outcome.word === 'FAIL' && { verdict: 'FAIL' as const }) };
    },
    // A getter: what is owed depends on how far the reinstall got when the abort reads it.
    get hand() {
      return [...(o.progress.step === 'started' ? [unknownInstallHand(base)] : []), checkHand(base.serial), ...(o.putBack === undefined ? [] : [stateHand(o.putBack.command)])];
    },
    ...(o.stateFile !== undefined && { stateFile: o.stateFile }),
    ...(o.block !== undefined && { block: o.block }),
    ...(o.cleanup !== undefined && { cleanup: o.cleanup }),
    ...(o.secs !== undefined && { secs: o.secs }),
  };
}

async function reinstalledProof(lab: LabEmu, o: ChooserWindowOptions, base: HandBase): Promise<Putback | undefined> {
  let installed = await labInstalled(lab);
  if (installed.state === 'unknown') return unknownDuringReinstall(base, installed.why);
  if (installed.state === 'missing') {
    await lab.adb(['install', o.apk]);
    installed = await labInstalled(lab);
    if (installed.state !== 'installed') {
      const said = installed.state === 'unknown' ? `unknown (${installed.why})` : 'still missing';
      return { ok: false, why: `interrupted during the reinstall: the lab was not installed; after the install it is ${said}`, hand: [installHandOf(base, installed)] };
    }
  }
  const catalog = lab.fs.read(o.catalog);
  const cells = catalog === undefined ? `the catalog ${nameInLine(o.catalog)} cannot be read` : await provenCells(lab, installed.path, catalog, o);
  if (cells === undefined) return undefined;
  return { ok: false, why: `interrupted during the reinstall: the installed lab not proven the pulled APK: ${cells}`, hand: [cellsHand(base, o.catalog, cells)] };
}
