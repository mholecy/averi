import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isMain } from '../../is-main.js';
import { adbLine, LAB_PACKAGE, PREFERRED_ARGV, type HandBase } from '../chooser-readers.js';
import { androidLab, CHOOSER_WINDOW, HANDLER_URLS } from './android-lab.js';
import { ANDROID_RN_NEED, androidRn, oldNode } from './android-rn.js';
import type { Asked } from './cases.js';
import type { BatchFs } from './io.js';
import { BUILD_SECS, labBlock, labBuild } from './lab-build.js';
import { CHECK_EXIT, CHECK_OUTCOME, checkWhy, type AcceptedEntry, type CheckExit } from './lab-chooser.js';
import { chooserWindow, cleanUp, readCheck, reinstallProgress, type Check, type StateRestore } from './lab-emu.js';
import { CATALOG_PATH, jvmDirs } from './lab-lines.js';
import { STATE_FILE } from './run-dir.js';
import type { Block, BlockCtx } from './runner.js';
import { knobs as readKnobs } from './select.js';
import {
  cleanStateCommand,
  deviceInHand,
  keptLiveRun,
  KNOBS,
  liveJudge,
  standingRun,
  standingSelection,
  type Standing,
  type StandingExit,
  type StandingKnobs,
  type StandingOptions,
} from './standing.js';
import { verdictLine, type Verdict } from './words.js';

/**
 * The standing lab run on the lab emulator (Gate B of docs/release.md): npm run truth:lab -- --out <dir outside the
 * checkout> --serial emulator-5554 [--groups chooser,forms]. The React Native block comes last, and its need alone
 * builds that app: a build that fails costs the native blocks nothing.
 */

/** The dismissal group is iOS only. */
const OUTSIDE_GROUPS = ['forms', 'visibility', 'ensure', 'carousel'] as const;
const REACT_NATIVE = 'react-native';
export const LAB_RUN_GROUPS = ['chooser', ...OUTSIDE_GROUPS, REACT_NATIVE] as const;
export type LabRunGroup = (typeof LAB_RUN_GROUPS)[number];
const BLOCK_IDS = ['lab', ...LAB_RUN_GROUPS] as const;

export const LAB_RUN_STANDING: Standing<LabRunGroup> = {
  batch: 'lab-run',
  device: 'serial',
  groups: LAB_RUN_GROUPS,
  hint: `${LAB_RUN_GROUPS.join(', ')}, or several joined by commas`,
  blockIds: BLOCK_IDS,
  blocksOf: (g) => [g],
};

/** Seconds, about 1.5 times the group's run on the lab. Each must be above B_LIVE's default. */
export const LIVE_SECS: Readonly<Partial<Record<LabRunGroup, number>>> = { visibility: 3000 };

export const HANDLERS_NEED = 'handlers';
export const EXPECTED_HANDLERS: Readonly<Record<string, number>> = { [HANDLER_URLS[0]]: 2, [HANDLER_URLS[1]]: 1 };
export const BEFORE_LABEL = 'chooser check before';
export const AFTER_LABEL = 'chooser check after';
export const LEFT_LABEL = 'chooser left a default';

const ACCEPTED: readonly AcceptedEntry[] = [];

/** React Native's run names every group: a case joins it by its cell's app. */
export const askedOf = (group: LabRunGroup): Asked => ({
  platform: 'android',
  app: group === REACT_NATIVE ? 'react-native' : 'native',
  sources: ['uiautomator'],
  cases: [],
  groups: group === REACT_NATIVE ? OUTSIDE_GROUPS : [group],
});

const runName = (group: LabRunGroup): string => `android-${group}`;

const liveBlock = (group: LabRunGroup): Pick<Block<StandingKnobs>, 'id' | 'label' | 'judge'> => {
  const label = `${group} verdict`;
  return { id: group, label, judge: liveJudge(label, runName(group)) };
};

/** No probe keeps lab data here, so putting the state back is writing the file. */
export function cleanState(fs: BatchFs, file: string): StateRestore {
  return {
    async restore() {
      fs.replace(file, `${JSON.stringify({ dirty: false })}\n`);
      return { ok: true, how: 'lab-run keeps no lab data: its state file written clean' };
    },
    command: cleanStateCommand(file),
  };
}

export function stateHand(serial: string | undefined, file: string): string {
  const s = deviceInHand('serial', serial);
  const run = dirname(file);
  const apk = join(dirname(dirname(run)), 'lab', basename(run), 'installed.apk');
  return (
    `  → ${adbLine(s, ['shell', ...PREFERRED_ARGV])}: a lab entry with mAlways=true left, ` +
    `${adbLine(s, ['uninstall', LAB_PACKAGE])} && ${adbLine(s, ['install', apk])}; ` +
    `a chooser in front, ${adbLine(s, ['shell', 'input', 'keyevent', 'KEYCODE_BACK'])}; ` +
    `${adbLine(s, ['shell', 'pm', 'path', LAB_PACKAGE])} (installed); then: ${cleanStateCommand(file)}`
  );
}

export function beforeLine(
  c: Pick<Check, 'exit' | 'focus' | 'preferred'>,
  base: HandBase,
): { line: string; hand: string[]; run: boolean } {
  const why = checkWhy(c.focus, c.preferred, ACCEPTED);
  const notRun = (v: Verdict, what: string, hand: string[] = []) => ({
    line: verdictLine(BEFORE_LABEL, v, `${what} — the chooser group not run: ${why}`),
    hand,
    run: false,
  });
  const exit: CheckExit = c.exit;
  if (exit === CHECK_EXIT.leak) {
    return notRun('FAIL', 'a lab default (mAlways=true) is set before the run', CHECK_OUTCOME[exit].hand(base));
  }
  if (exit === CHECK_EXIT.chooser) {
    return notRun('ERROR', 'a chooser is in front before the run (read only: nothing pressed)');
  }
  if (exit === CHECK_EXIT.unproven) {
    return notRun('ERROR', 'the preferred activities or the focus not proven clean (read only: nothing pressed)');
  }
  if (exit === CHECK_EXIT.lastChosen) {
    const said = `a last-chosen entry (mAlways=false: no default; no reinstall clears it): ${why}`;
    return { line: verdictLine(BEFORE_LABEL, 'WARN', said), hand: [], run: true };
  }
  return { line: verdictLine(BEFORE_LABEL, 'OK', why), hand: [], run: true };
}

/** Cuts lab-emu.ts#cleanUp's line at its words for what the reinstall did; a line without them is kept whole. */
export function leftLine(c: { line: string; check: Pick<Check, 'focus' | 'preferred'> }): string {
  const at = c.line.search(/; (?:NOT )?cleared: /);
  if (at < 0) return c.line;
  const why = checkWhy(c.check.focus, c.check.preferred, ACCEPTED);
  const said = `the chooser group's run left a lab default (mAlways=true) — ${BEFORE_LABEL} found none: ${why}`;
  return verdictLine(AFTER_LABEL, 'FAIL', `${said}${c.line.slice(at)}`);
}

export async function labRun(o: StandingOptions): Promise<StandingExit> {
  const { wanted, config } = standingSelection(o, LAB_RUN_STANDING);
  const serial = config.ok ? config.config.serial : undefined;
  // A bad knob is refused by runBatch, before anything is built.
  const pre = readKnobs(KNOBS, o.env);
  const build = labBuild({ ...(pre.ok ? { secs: pre.values.B_BUILD } : {}), jvms: o.jvms });
  const android = androidLab({ build: build.android, settle: o.wait });
  const rn = androidRn({ open: android.open, secs: pre.ok ? pre.values.B_BUILD : BUILD_SECS, jvms: o.jvms ?? jvmDirs(homedir()) });

  const liveRun = (ctx: BlockCtx<StandingKnobs>, group: LabRunGroup): Promise<void> =>
    keptLiveRun(ctx, runName(group), askedOf(group), LIVE_SECS[group]);

  const chooser: Block<StandingKnobs> = {
    ...liveBlock('chooser'),
    needs: ['android', HANDLERS_NEED],
    stateful: { what: 'the chooser window not put back', hand: (file) => [stateHand(serial, file)] },
    async run(ctx) {
      const opened = await android.open(ctx);
      if (!opened.ok) return ctx.verdict('INCONCLUSIVE', opened.why);
      const emu = opened.value;
      const apk = android.pulled();
      if (apk === undefined) {
        return ctx.verdict('INCONCLUSIVE', 'no APK was pulled at the lab check: no reinstall could be proven, so the chooser group is not run');
      }
      const base: HandBase = { serial: emu.serial, apk, then: adbLine(emu.serial, ['shell', ...PREFERRED_ARGV]) };
      const before = beforeLine(await readCheck(emu, ACCEPTED), base);
      ctx.verdictAndHand({ line: before.line, hand: before.hand });
      if (!before.run) {
        return ctx.verdict('INCONCLUSIVE', `the lab not proven clean before the chooser group (${BEFORE_LABEL}'s line) — not run`);
      }
      const stateFile = join(ctx.dir, STATE_FILE);
      const putBack = cleanState(ctx.fs, stateFile);
      await putBack.restore(ctx.bounded);
      const catalog = join(ctx.config.repo, CATALOG_PATH);
      const opts = { apk, catalog, dir: ctx.dir, accepted: ACCEPTED, progress: reinstallProgress(), stateFile, putBack };
      const window = { ...opts, block: ctx.id, cleanup: AFTER_LABEL, secs: ctx.knobs.B_RESTORE };
      ctx.open(CHOOSER_WINDOW, chooserWindow(emu, window));
      await liveRun(ctx, 'chooser');
      const after = await cleanUp(emu, { ...opts, label: AFTER_LABEL });
      const left = after.check.exit === CHECK_EXIT.leak;
      ctx.verdictAndHand({ line: left ? leftLine(after) : after.line, hand: after.hand });
      if (left) {
        const why = `the chooser group's run left a lab default (mAlways=true): ${BEFORE_LABEL} found none, ${AFTER_LABEL} found one`;
        ctx.verdict('FAIL', why, LEFT_LABEL);
      }
      // While the window is still open, so no await lies between the clean state and the close.
      if (after.hand.length === 0) await putBack.restore(ctx.bounded);
      ctx.close(CHOOSER_WINDOW);
    },
  };

  const outside = (group: Exclude<LabRunGroup, 'chooser'>, need: string): Block<StandingKnobs> => ({ ...liveBlock(group), needs: [need], run: (ctx) => liveRun(ctx, group) });

  // Beside native blocks React Native's need waits for them; alone, the lab block takes it.
  const native = LAB_RUN_GROUPS.some((g) => g !== REACT_NATIVE && wanted.includes(g));
  const lab = labBlock(native ? ['android', ...(wanted.includes('chooser') ? [HANDLERS_NEED] : [])] : [ANDROID_RN_NEED], { build });
  const blocks = [lab, chooser, ...OUTSIDE_GROUPS.map((g) => outside(g, 'android')), outside(REACT_NATIVE, ANDROID_RN_NEED)];
  // Asked before anything is done: its need would meet an old Node only after every native block.
  const old = wanted.includes(REACT_NATIVE) ? oldNode(o.node ?? process.versions.node) : undefined;
  return standingRun(o, LAB_RUN_STANDING, {
    blocks,
    wanted,
    reasons: old === undefined ? [] : [old],
    needs: { ...build.needs, android: android.need, [HANDLERS_NEED]: android.handlersNeed(EXPECTED_HANDLERS), [ANDROID_RN_NEED]: rn.need },
    lastly: [build.lastly, rn.lastly],
    config,
    holdCheckout: true,
  });
}

if (isMain(import.meta.url)) process.exit(await labRun({ argv: process.argv.slice(2), env: process.env }));
