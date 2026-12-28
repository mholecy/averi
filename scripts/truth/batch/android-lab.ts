import { join } from 'node:path';
import { LAB_AVD, LAB_AVD37, pause } from '../lab-device.js';
import type { Run } from './bounded.js';
import { freshIn, type BatchFs } from './io.js';
import { CELLS_ENTRY, handlers, LabEmu, labInstalled, UNZIP_SECS } from './lab-emu.js';
import { CATALOG_PATH, cellsWhy, type Opened } from './lab-lines.js';
import { checkDevice, type BuildRef } from './lab-build.js';
import type { NeedCtx, NeedSpec } from './runner.js';
import { NO_SERIAL, NO_SERIAL37, type BatchConfig, type NeedResult } from './runner-lines.js';
import { exitText, failedCall, nameInLine } from './words.js';
export const HANDLER_URLS: readonly string[] = ['averilab://shared/open', 'averilab://cell/open'];
export const CHOOSER_WINDOW = 'D55 chooser';
export const LAB_EMULATOR = `${LAB_AVD} emulator`;

type OpenEmulator = (c: { bounded: Run; config: BatchConfig; fs: BatchFs }) => Promise<Opened<LabEmu>>;

const EMULATORS = { serial: { avd: LAB_AVD, missing: NO_SERIAL }, serial37: { avd: LAB_AVD37, missing: NO_SERIAL37 } } as const;

export function emulatorOpener(which: keyof typeof EMULATORS, settle: (ms: number) => Promise<unknown> = pause): OpenEmulator {
  const { avd, missing } = EMULATORS[which];
  return async (c) => {
    const serial = c.config[which];
    if (serial === undefined) return { ok: false, why: missing };
    const r = await LabEmu.open(serial, c.bounded, { fs: c.fs, settle, avds: [avd] });
    return r.ok ? { ok: true, value: r.emu } : r;
  };
}

const countText = (n: number | { why: string }): string => (typeof n === 'number' ? `${n}` : `not read (${n.why})`);

export interface AndroidLabOptions {
  build?: BuildRef;
  settle?: (ms: number) => Promise<unknown>;
}

export interface AndroidLab {
  need: NeedSpec;
  pulled(): string | undefined;
  open: OpenEmulator;
  handlersNeed(expect: Readonly<Record<string, number>>): NeedSpec;
}

export function androidLab(o: AndroidLabOptions = {}): AndroidLab {
  let pulled: string | undefined;
  const open = emulatorOpener('serial', o.settle);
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
    const counts: string[] = [];
    for (const url of HANDLER_URLS) counts.push(`${url} ${countText(await handlers(emu, url))}`);
    const said = counts.join(', ');
    c.fs.append(join(c.labDir, 'android-handlers.txt'), `handlers: ${said}\n`);
    return { how: `the APK's ${CELLS_ENTRY} is main's (pulled: ${local}); handlers: ${said}` };
  };
  const check = (c: NeedCtx): Promise<NeedResult> =>
    checkDevice<LabEmu>(c, o.build, {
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
