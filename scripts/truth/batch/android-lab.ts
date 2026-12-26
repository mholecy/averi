import { basename, join } from 'node:path';
import { LAB_AVD, pause } from '../lab-device.js';
import type { Run } from './bounded.js';
import { freshIn, type BatchFs } from './io.js';
import { shellQuote } from './shell.js';
import { CLEANUP_LABEL, compareReads, comparedLine, sanitizeFixture, type ShellRead } from './lab-chooser.js';
import { CELLS_ENTRY, chooserWindow, cleanUp, handlers, LabEmu, labInstalled, readClipboard, readRoleHolders, UNZIP_SECS, type Cleanup, type ReinstallOptions, type StateRestore } from './lab-emu.js';
import { CATALOG_PATH, cellsWhy, type Opened } from './lab-lines.js';
import { checkDevice, type BuildRef } from './lab-build.js';
import type { BlockCtx, NeedCtx, NeedSpec } from './runner.js';
import { NO_SERIAL, type BatchConfig, type NeedResult } from './runner-lines.js';
import { stateOf } from './run-dir.js';
import { exitText, failedCall, nameInLine } from './words.js';

export const ANDROID_NEED = 'android';
export const HANDLER_URLS: readonly string[] = ['averilab://shared/open', 'averilab://cell/open'];
export const CHOOSER_WINDOW = 'D55 chooser';
export const LAB_EMULATOR = `${LAB_AVD} emulator`;

const countText = (n: number | { why: string }): string => (typeof n === 'number' ? `${n}` : `not read (${n.why})`);

export interface AndroidLabOptions {
  build?: BuildRef;
  requireBuild?: boolean;
  handlers?: readonly string[];
  settle?: (ms: number) => Promise<unknown>;
}

export interface AndroidLab {
  need: NeedSpec;
  pulled(): string | undefined;
  counts(): Readonly<Record<string, number | { why: string }>>;
  open(c: { bounded: Run; config: BatchConfig; fs: BatchFs }): Promise<Opened<LabEmu>>;
  handlersNeed(expect: Readonly<Record<string, number>>): NeedSpec;
}

export function androidLab(o: AndroidLabOptions = {}): AndroidLab {
  let pulled: string | undefined;
  const counts: Record<string, number | { why: string }> = {};
  const urls = o.handlers ?? HANDLER_URLS;
  const open: AndroidLab['open'] = async (c) => {
    if (c.config.serial === undefined) return { ok: false, why: NO_SERIAL };
    const r = await LabEmu.open(c.config.serial, c.bounded, { fs: c.fs, settle: o.settle ?? pause });
    return r.ok ? { ok: true, value: r.emu } : r;
  };
  const cells = async (c: NeedCtx, emu: LabEmu): Promise<{ how: string } | { why: string }> => {
    const installed = await labInstalled(emu);
    if (installed.state !== 'installed') return { why: installed.state === 'missing' ? 'the lab APK is not installed (pm path)' : `whether the lab is installed is unknown (${installed.why})` };
    const local = freshIn(c.fs, c.labDir, 'installed.apk');
    const pull = await emu.adb(['pull', installed.path, local]);
    if (failedCall(pull) || !c.fs.exists(local)) return { why: `the installed APK not pulled (${failedCall(pull) ? exitText(pull) : 'exit 0 but no file'})` };
    pulled = local;
    const unzipped = await emu.run('unzip', ['-p', local, CELLS_ENTRY], { secs: UNZIP_SECS });
    if (!failedCall(unzipped)) c.fs.createExclusive(freshIn(c.fs, c.labDir, 'android-installed-cells.json'), unzipped.out);
    const why = cellsWhy(failedCall(unzipped) ? undefined : unzipped.out, c.fs.read(join(c.config.repo, CATALOG_PATH)), `the installed APK (${nameInLine(installed.path)})`);
    if (why !== undefined) return { why };
    for (const url of urls) counts[url] = await handlers(emu, url);
    const said = urls.map((u) => `${u} ${countText(counts[u])}`).join(', ');
    c.fs.append(join(c.labDir, 'android-handlers.txt'), `handlers: ${said}\n`);
    return { how: `the APK's ${CELLS_ENTRY} is main's (pulled: ${local}); handlers: ${said}` };
  };
  const check = (c: NeedCtx): Promise<NeedResult> =>
    checkDevice<LabEmu>(c, o, {
      open: () => open(c),
      installWord: 'adb install -r',
      install: (emu, built) => emu.adb(['install', '-r', built]),
      cells: (emu) => cells(c, emu),
      describe: (emu) => `${LAB_EMULATOR} ${nameInLine(emu.serial)}`,
    });
  const alive = async (c: NeedCtx): Promise<NeedResult> => {
    const opened = await open(c);
    if (!opened.ok) return opened;
    const installed = await labInstalled(opened.value);
    if (installed.state === 'installed') return { ok: true, how: 'adb answers; the lab installed' };
    return { ok: false, why: installed.state === 'missing' ? 'the lab APK is not installed (pm path)' : installed.why };
  };
  return {
    need: { check, alive },
    pulled: () => pulled,
    counts: () => ({ ...counts }),
    open,
    handlersNeed(expect) {
      const asked = async (c: NeedCtx): Promise<NeedResult> => {
        const opened = await open(c);
        if (!opened.ok) return opened;
        const off: string[] = [];
        const read: string[] = [];
        for (const [url, want] of Object.entries(expect)) {
          const n = await handlers(opened.value, url);
          read.push(`${url} ${countText(n)}`);
          if (n !== want) off.push(`${url} has ${countText(n)} handler(s), ${want} expected`);
        }
        return off.length === 0 ? { ok: true, how: `handlers as expected: ${read.join(', ')}` } : { ok: false, why: off.join('; ') };
      };
      return { check: asked, alive: asked };
    },
  };
}

export interface ReadLabels {
  roles?: string;
  clipboard?: string;
}

const READS: Readonly<Record<keyof ReadLabels, (emu: LabEmu) => Promise<ShellRead>>> = { roles: readRoleHolders, clipboard: readClipboard };

export async function withReads<T>(ctx: BlockCtx, emu: LabEmu, labels: ReadLabels, work: () => Promise<T>): Promise<T> {
  const asked = (Object.keys(READS) as (keyof ReadLabels)[]).filter((k) => labels[k] !== undefined);
  const before = new Map<keyof ReadLabels, ShellRead>();
  for (const k of asked) before.set(k, await READS[k](emu));
  const r = await work();
  for (const k of asked) ctx.verdictLines([comparedLine(labels[k]!, compareReads(before.get(k)!, await READS[k](emu)))]);
  return r;
}

export function keepTree(ctx: Pick<BlockCtx, 'dir' | 'fs' | 'step'>, name: string, text: string, serial: string): { path: string; fit: boolean } {
  const path = freshIn(ctx.fs, ctx.dir, name);
  ctx.fs.createExclusive(path, text);
  const s = sanitizeFixture(text, serial);
  ctx.step('NOTE', `${basename(path)} kept; ${s.ok ? 'fit as a fixture as it is' : `not fit as a fixture as it is (it holds ${s.hits.map(nameInLine).join(', ')}): sanitise it before committing`}`);
  return { path, fit: s.ok };
}

export interface ProbeRestoreOptions {
  repo: string;
  probe: string;
  args: readonly string[];
  stateFile: string;
  secs: number;
  fs: BatchFs;
  stateCommand?: string;
}

export function probeRestore(o: ProbeRestoreOptions): StateRestore {
  const argv = ['--import', 'tsx', o.probe, '--restore', ...o.args, '--state', o.stateFile];
  const name = basename(o.probe);
  return {
    async restore(run) {
      const r = await run(process.execPath, argv, { secs: o.secs, cwd: o.repo });
      if (failedCall(r)) return { ok: false, why: `${name} --restore: ${exitText(r)}` };
      const state = stateOf(o.fs, o.stateFile);
      return state === 'clean' ? { ok: true, how: `${name} --restore: its state file clean` } : { ok: false, why: `${name} --restore exited 0, but its state file is ${state}` };
    },
    command: ['node', ...argv].map(shellQuote).join(' '),
    ...(o.stateCommand !== undefined && { stateCommand: o.stateCommand }),
  };
}

export async function chooserStretch(ctx: BlockCtx, emu: LabEmu, o: ReinstallOptions & { cleanup?: string; secs?: number }, work: () => Promise<void>): Promise<Cleanup> {
  const label = o.cleanup ?? CLEANUP_LABEL;
  ctx.open(CHOOSER_WINDOW, chooserWindow(emu, { ...o, block: ctx.id, cleanup: label }));
  await work();
  const c = await cleanUp(emu, { ...o, label });
  ctx.verdictAndHand({ line: c.line, hand: c.hand });
  ctx.close(CHOOSER_WINDOW);
  return c;
}
