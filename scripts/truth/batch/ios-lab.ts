import { join } from 'node:path';
import { LAB_APP, pause } from '../lab-device.js';
import type { WindowSpec } from './abort.js';
import type { Asked } from './cases.js';
import { boundFor, CLOSE_GRACE_MS, GRACE_MS, type Call, type CallResult, type Run } from './bounded.js';
import { freshIn, type BatchFs } from './io.js';
import { PROTECTED, protectedLine, type ProtectedRead } from './ios-defaults.js';
import { backup, compare, domainsWindow, LabSim, readProtected, restore } from './ios-domains.js';
import { CATALOG_PATH, cellsWhy, companionPattern, disconnectArgv, disconnectWarning, idbFailText, LSOF_ARGV, openInAlertOf, pkillOf, portOf, portPart, wdaBlockedOf, wdaHandOf, wdaKillPatterns, wdaRestoredOf, type Opened, type PortRead } from './lab-lines.js';
import { checkDevice, type BuildRef } from './lab-build.js';
import type { BlockCtx, LastStep, NeedCtx, NeedEndCtx, NeedSpec } from './runner.js';
import { NO_UDID, type BatchConfig, type NeedResult } from './runner-lines.js';
import { STATE_FILE, stateOf } from './run-dir.js';
import { exitText, failedCall, nameInLine, type StepWord } from './words.js';

/** The runner's exit rewrites the domains: a restore before it would be undone. */
export const WDA_EXIT_WAIT_MS = 4000;
export const PORT_RECHECK_MS = 1500;
export const CHECK_WAIT_MS = 2000;
export const RESET_WAIT_MS = 3000;
export const ALERT_WAIT_MS = 1000;
export const ALERT_TAPS = 2;
export const HOST_SECS = 10;
export const IOS_NEED = 'ios';
/** Its two calls' own bounds, each with its stop: the end's read then always reaches the SUMMARY. */
export const IOS_END_SECS = 2 * (boundFor('xcrun', [])! + (GRACE_MS + CLOSE_GRACE_MS) / 1000);

export interface LabCtx {
  bounded: Run;
  step(word: StepWord, text: string): void;
}

export class IosSim {
  private constructor(
    readonly sim: LabSim,
    readonly run: Run,
    readonly wait: (ms: number) => Promise<unknown>,
  ) {}

  static async open(udid: string, run: Run, o: { fs?: BatchFs; wait?: (ms: number) => Promise<unknown> } = {}): Promise<Opened<IosSim>> {
    const r = await LabSim.open(udid, run, o.fs);
    return r.ok ? { ok: true, value: new IosSim(r.sim, run, o.wait ?? pause) } : r;
  }

  get udid(): string {
    return this.sim.udid;
  }

  get fs(): BatchFs {
    return this.sim.fs;
  }

  using(run: Run): IosSim {
    return new IosSim(this.sim.using(run), run, this.wait);
  }

  simctl(words: readonly string[], call?: Call): Promise<CallResult> {
    return this.run('xcrun', ['simctl', ...words], call);
  }

  idb(words: readonly string[]): Promise<CallResult> {
    return this.run('idb', [...words, '--udid', this.udid]);
  }
}

interface Killer {
  run: Run;
  udid: string;
  wait: (ms: number) => Promise<unknown>;
}

const portNow = async (k: Killer): Promise<PortRead> => portOf(await k.run('lsof', LSOF_ARGV, { secs: HOST_SECS }));

async function killListeners(k: Killer, pids: readonly number[]): Promise<string[]> {
  const whys: string[] = [];
  for (const pid of pids.filter((p) => p !== process.pid)) {
    const r = await k.run('kill', ['-TERM', String(pid)], { secs: HOST_SECS });
    if (failedCall(r)) whys.push(`kill ${pid}: ${exitText(r)}`);
  }
  return whys;
}

async function portFree(k: Killer): Promise<{ port: PortRead; killed: boolean; whys: string[] }> {
  const first = await portNow(k);
  if (first.state !== 'busy') return { port: first, killed: false, whys: [] };
  const whys = await killListeners(k, first.pids);
  await k.wait(PORT_RECHECK_MS);
  return { port: await portNow(k), killed: true, whys };
}

export async function killLabWda(k: Killer): Promise<{ port: PortRead; killed: boolean; whys: string[] }> {
  const whys: string[] = [];
  for (const p of wdaKillPatterns(k.udid)) {
    const r = pkillOf(await k.run('pkill', ['-f', p], { secs: HOST_SECS }));
    if ('why' in r) whys.push(r.why);
  }
  const free = await portFree(k);
  return { ...free, whys: [...whys, ...free.whys] };
}

/** A pkill alone leaves an entry in idb's companion list that the next run's idb trusts, hence the disconnect. */
export async function endCompanion(k: { run: Run; udid: string }): Promise<{ whys: string[]; warning: string | undefined }> {
  const killed = pkillOf(await k.run('pkill', ['-f', companionPattern(k.udid)], { secs: HOST_SECS }));
  const warning = disconnectWarning(await k.run('idb', disconnectArgv(k.udid), { secs: HOST_SECS }));
  return { whys: [...('why' in killed ? [killed.why] : []), ...(warning === undefined ? [] : [warning])], warning };
}

/** No kept group of bounded.ts#Calls holds these: launchd holds the runner, and the companion left its call's group. */
export function endLabProcesses(guarded: () => string | undefined, wait: (ms: number) => Promise<unknown> = pause): LastStep {
  return async ({ run, step }) => {
    const udid = guarded();
    if (udid === undefined) return;
    const { port, killed, whys } = await killLabWda({ run, udid, wait });
    const part = portPart(port, killed);
    if (port.state !== 'free') whys.push(part);
    whys.push(...(await endCompanion({ run, udid })).whys);
    const said = `the lab's WebDriverAgent (${part}) and idb_companion of ${nameInLine(udid)} ended`;
    if (whys.length === 0) step('NOTE', said);
    else step('WARN', `${said}, not all proven: ${whys.join('; ')}`);
  };
}

export async function health(lab: IosSim): Promise<string | undefined> {
  const tree = await lab.idb(['ui', 'describe-all']);
  if (failedCall(tree)) return `describe-all: ${idbFailText(tree)}`;
  const swipe = await lab.idb(['ui', 'swipe', '200', '600', '200', '400']);
  return failedCall(swipe) ? `swipe: ${exitText(swipe)}` : undefined;
}

export type Dismissal = { state: 'none' } | { state: 'dismissed'; how: string } | { state: 'stuck'; why: string } | { state: 'unread'; why: string };

/** Nothing but that alert's Cancel may be tapped. */
export async function dismissOpenIn(lab: IosSim): Promise<Dismissal> {
  const read = async () => openInAlertOf(await lab.idb(['ui', 'describe-all', '--json']));
  let found = await read();
  for (let attempt = 1; found.state === 'found'; attempt++) {
    const { cancel } = found;
    if (cancel === undefined) return { state: 'stuck', why: `the open-in alert ${nameInLine(found.label)} has no Cancel button with a frame (buttons: ${found.buttons.map(nameInLine).join(', ')})` };
    if (attempt > ALERT_TAPS) return { state: 'stuck', why: `the open-in alert ${nameInLine(found.label)} is still up after ${ALERT_TAPS} Cancel taps` };
    const [x, y] = [Math.round(cancel.x), Math.round(cancel.y)];
    await lab.idb(['ui', 'tap', String(x), String(y)]);
    await lab.wait(ALERT_WAIT_MS);
    found = await read();
    if (found.state === 'none') return { state: 'dismissed', how: `Cancel tapped at ${x},${y} (attempt ${attempt})` };
  }
  return found;
}

export type ResetResult = { ok: true; warning?: string } | { ok: false; why: string };

export async function reset(c: LabCtx, lab: IosSim): Promise<ResetResult> {
  c.step('NOTE', `ios-reset: ${nameInLine(lab.udid)}, its idb companion and the lab's WebDriverAgent`);
  const { warning } = await endCompanion(lab);
  await killLabWda(lab);
  await lab.simctl(['shutdown', lab.udid]);
  for (const words of [['boot', lab.udid], ['bootstatus', lab.udid, '-b']]) {
    const r = await lab.simctl(words);
    if (failedCall(r)) return { ok: false, why: `simctl ${words[0]}: ${exitText(r)}` };
  }
  await lab.wait(RESET_WAIT_MS);
  await lab.simctl(['launch', lab.udid, LAB_APP.native.bundle]);
  await lab.wait(RESET_WAIT_MS);
  const sick = await health(lab);
  if (sick !== undefined) return { ok: false, why: `the health check after the reset: ${sick}` };
  if (warning === undefined) {
    c.step('OK', 'ios-reset');
    return { ok: true };
  }
  c.step('WARN', `ios-reset: ${warning}`);
  return { ok: true, warning };
}

export async function iosCheck(c: LabCtx, lab: IosSim, label: string): Promise<ResetResult> {
  await killLabWda(lab);
  await lab.wait(CHECK_WAIT_MS);
  const alert = await dismissOpenIn(lab);
  if (alert.state === 'dismissed') c.step('WARN', `open-in alert before ${label}: dismissed — ${alert.how}`);
  if (alert.state === 'unread') c.step('NOTE', `open-in alert before ${label} not read: ${alert.why}`);
  const sick = alert.state === 'stuck' ? `the open-in alert could not be dismissed: ${alert.why}` : await health(lab);
  if (sick === undefined) {
    c.step('OK', `ios-health before ${label}`);
    return { ok: true };
  }
  c.step('WARN', `ios-health before ${label}: ${sick} — resetting`);
  const done = await reset(c, lab);
  if (done.ok) return done;
  c.step('ERROR', `ios-reset before ${label} failed: ${done.why}`);
  return { ok: false, why: `the iOS reset before ${label} failed: ${done.why}` };
}

export async function installedCells(lab: IosSim, o: { repo: string; labDir: string }): Promise<string | undefined> {
  const r = await lab.simctl(['get_app_container', lab.udid, LAB_APP.native.bundle, 'app']);
  if (failedCall(r) || r.out.trim() === '') return `the lab app is not installed (simctl get_app_container: ${failedCall(r) ? exitText(r) : 'no path'})`;
  const app = r.out.trim();
  const installed = lab.fs.read(join(app, 'cells.json'));
  if (installed !== undefined) lab.fs.createExclusive(freshIn(lab.fs, o.labDir, 'ios-installed-cells.json'), installed);
  return cellsWhy(installed, lab.fs.read(join(o.repo, CATALOG_PATH)), `the installed app (${nameInLine(app)})`);
}

export interface IosLabOptions {
  build?: BuildRef;
  requireBuild?: boolean;
  reset?: boolean;
  wait?: (ms: number) => Promise<unknown>;
}

export interface IosLab {
  need: NeedSpec;
  open(c: { bounded: Run; config: BatchConfig; fs: BatchFs }): Promise<Opened<IosSim>>;
  endStretch(ctx: BlockCtx, lab: IosSim): Promise<void>;
  lastly: LastStep;
}

const readText = (p: ProtectedRead): string => (p.state === 'value' ? nameInLine(p.value) : p.state === 'absent' ? 'absent' : `unreadable (${p.why})`);

export function iosLab(o: IosLabOptions = {}): IosLab {
  let start: ProtectedRead | undefined;
  let guarded: string | undefined;
  const open: IosLab['open'] = async (c) => (c.config.udid === undefined ? { ok: false, why: NO_UDID } : IosSim.open(c.config.udid, c.bounded, { fs: c.fs, wait: o.wait }));
  const check = (c: NeedCtx): Promise<NeedResult> =>
    checkDevice<IosSim>(c, o, {
      async open() {
        const opened = await open(c);
        if (!opened.ok) return opened;
        const lab = opened.value;
        guarded = lab.udid;
        const done: ResetResult = o.reset === false ? { ok: true } : await reset(c, lab);
        if (!done.ok) return { ok: false, why: `the initial iOS reset failed: ${done.why}` };
        start = await readProtected(lab.sim);
        c.step('NOTE', `${PROTECTED.domain}'s finportal key at the iOS stretch's start: ${readText(start)} (read only: no batch writes it)`);
        return { ...opened, warning: done.warning };
      },
      installWord: 'simctl install',
      install: (lab, built) => lab.simctl(['install', lab.udid, built]),
      async cells(lab) {
        const why = await installedCells(lab, { repo: c.config.repo, labDir: c.labDir });
        return why === undefined ? { how: "the installed cells.json is main's" } : { why };
      },
      describe: (lab) => `${lab.sim.description}${o.reset === false ? '' : ', reset'}`,
    });
  const alive = async (c: NeedCtx): Promise<NeedResult> => {
    const opened = await open(c);
    if (!opened.ok) return opened;
    const tree = await opened.value.idb(['ui', 'describe-all']);
    return failedCall(tree) ? { ok: false, why: `idb ui describe-all: ${idbFailText(tree)}` } : { ok: true, how: 'idb answers' };
  };
  const lineAt = (end: ProtectedRead): string => protectedLine(start ?? { state: 'unreadable', why: "not read at the iOS stretch's start" }, end);
  const end = async (c: NeedEndCtx): Promise<void> => {
    const opened = await open(c);
    c.protectedLine(lineAt(opened.ok ? await readProtected(opened.value.sim) : { state: 'unreadable', why: opened.why }));
  };
  return {
    need: { check, alive, end, endSecs: IOS_END_SECS, endUnread: (why) => lineAt({ state: 'unreadable', why }) },
    open,
    async endStretch(ctx, lab) {
      ctx.protectedLine(lineAt(await readProtected(lab.sim)));
    },
    lastly: endLabProcesses(() => guarded, o.wait),
  };
}

export const WDA_WINDOW = 'WDA window';

async function putBackWda(lab: IosSim, stateFile: string): Promise<{ ok: boolean; line: string; hand: string[] }> {
  await killLabWda(lab);
  await lab.wait(WDA_EXIT_WAIT_MS);
  const { port, killed } = await portFree(lab);
  // A runner still listening would undo a restore at its exit: nothing is put back until it is gone.
  if (port.state !== 'free') return wdaBlockedOf(port, killed, windowHand(lab, stateFile));
  const r = await restore(lab.sim, stateFile);
  return wdaRestoredOf(r, killed, windowHand(lab, stateFile));
}

const windowHand = (lab: IosSim, stateFile: string): string[] => wdaHandOf(lab.udid, domainsWindow(lab.sim, stateFile).hand, stateFile);

export function wdaWindowSpec(lab: IosSim, stateFile: string, o: { block?: string; secs?: number | undefined } = {}): WindowSpec {
  return {
    async restore(run) {
      const r = await putBackWda(lab.using(run), stateFile);
      return r.ok ? { ok: true, how: r.line } : { ok: false, why: r.line, hand: r.hand };
    },
    get hand() {
      return windowHand(lab, stateFile);
    },
    stateFile,
    ...(o.block !== undefined && { block: o.block }),
    ...(o.secs !== undefined && { secs: o.secs }),
  };
}

export interface WdaWindowOptions {
  runs?: readonly { name: string; asked: Asked }[];
  work(): Promise<void>;
  stateFile?: string;
  secs?: number;
}

/**
 * Not put back, the block is INCONCLUSIVE at once: no judge's PASS may stand for a run that left the lab's settings
 * changed.
 */
export async function wdaWindow(ctx: BlockCtx, lab: IosSim, o: WdaWindowOptions): Promise<{ ran: boolean; putBack: boolean; warnings: string[] }> {
  for (const r of o.runs ?? []) ctx.asksLive(r.name, r.asked);
  const stateFile = o.stateFile ?? join(ctx.dir, STATE_FILE);
  const warnings: string[] = [];
  const check = async (label: string): Promise<ResetResult> => {
    const done = await iosCheck(ctx, lab, label);
    if (done.ok && done.warning !== undefined) warnings.push(done.warning);
    return done;
  };
  const notRun = (why: string) => {
    ctx.err(`the WDA window: ${why}`);
    ctx.verdict('INCONCLUSIVE', `the WDA window did not run: ${why}`);
    return { ran: false, putBack: true, warnings };
  };
  const first = await check('the WDA window');
  if (!first.ok) return notRun(`${first.why} — no wda run (nothing changed)`);
  const b = await backup(lab.sim, stateFile);
  if (!b.ok) return notRun(`the simulator domains could not be backed up — no wda run (nothing changed): ${b.why}`);
  ctx.note(b.line);
  ctx.open(WDA_WINDOW, wdaWindowSpec(lab, stateFile, { block: ctx.id, secs: o.secs }));
  await o.work();
  const put = await putBackWda(lab, stateFile);
  ctx.verdictLines([put.line]);
  if (put.ok) ctx.close(WDA_WINDOW);
  else {
    ctx.err(`the WDA window: the simulator not provably put back — the window stays open, its hand lines go to RESTORE`);
    ctx.verdict('INCONCLUSIVE', "the lab's settings not put back (see RESTORE)");
  }
  await check('iOS end');
  // Compared only once the restore verified: this catches a late writer.
  if (stateOf(lab.fs, stateFile) === 'clean') ctx.verdictAndHand(await compare(lab.sim, stateFile));
  return { ran: true, putBack: put.ok, warnings };
}
