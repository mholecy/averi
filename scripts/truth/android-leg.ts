import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hostPaths } from '../release/clean-log.js';
import { boundedExec, detachedExec } from './android-reader.js';
import { STANDING_EXIT } from './batch/standing.js';
import { firstLineOf, messageOf, SUMMARY_MARKER, verdictLine } from './batch/words.js';
import { whyRefused } from './installed-apps.js';
import { AndroidLab, LAB_AVDS, type Exec } from './lab-device.js';
import { exitOf, onInterrupt, serialOf, type Judged } from './measure-reader.js';
import { keepBetter, writeAnswer } from './measure-records.js';
import type { LabApp } from './schema.js';

/**
 * What measure-android.ts's legs that keep a record of their own share (measure-wipe.ts, measure-pair.ts, measure-focus.ts): the lab
 * emulator taken by its serial and guarded, its lab apps held against this checkout's, the leg run under its bound, its
 * answer.json left in `--out` and kept, scrubbed, in ANDROID_RECORDS, and the lab apps stopped, on a Ctrl-C too. It
 * starts, restarts and wipes no device and installs no app.
 */
export const ANDROID_RECORDS = 'docs/truth/live-records/android-measure';

export type LegAnswer = { judged: Judged; answer: object };
export interface AndroidLeg {
  leg: string;
  /** What it measures, as its verdict line names it. */
  label: string;
  /** The lab apps it drives. */
  apps: readonly LabApp[];
  /** Its bound in seconds, and what the first line says of its size. */
  secs: number;
  size: string;
  /** Its folder in ANDROID_RECORDS, `api` the device's level. */
  record(api: string): string;
  /** `kept` writes the answer as it stands, so that a leg killed midway leaves it in `--out`. */
  run(g: { serial: string; labs: Record<LabApp, AndroidLab>; over(): boolean; kept(a: LegAnswer): void }): Promise<LegAnswer>;
}

/** A leg refused before anything was done. */
export function refused(said: string): number {
  console.error(`ERROR ${said} — nothing was done`);
  return STANDING_EXIT.nothingDone;
}

export async function runAndroidLeg(l: AndroidLeg, o: { serial?: string; out?: string }): Promise<number> {
  if (o.out !== undefined && !isAbsolute(o.out)) return refused(`--out ${o.out} is not an absolute path`);
  let ending = false;
  const [during, atEnd] = [boundedExec(promisify(execFile), 60_000), detachedExec(20_000)];
  const exec: Exec = (file, args) => (ending ? atEnd : during)(file, args);
  const taken = serialOf(o.serial, o.serial === undefined ? (await exec('adb', ['devices'])).stdout : '');
  if ('why' in taken) return refused(taken.why);
  const { serial } = taken;
  const lab = (app: LabApp) => new AndroidLab(serial, { avds: LAB_AVDS, app, exec });
  const labs = { native: lab('native'), 'react-native': lab('react-native') };
  let device: string;
  try {
    device = await labs.native.describe();
    await labs['react-native'].guard();
  } catch (e) {
    return refused(firstLineOf(messageOf(e)));
  }
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const apps = await whyRefused(l.apps, { serial });
  if (apps !== undefined) return refused(apps);
  // A folder of its own: all that is in it is kept as the record.
  const out = join(o.out ?? join(tmpdir(), `averi-${l.leg}-${process.pid}`), l.leg);
  mkdirSync(out, { recursive: true });
  console.log(`${device}, ${serial}; ${out}; ${l.size}, at most ${Math.ceil(l.secs / 60)} minutes`);
  const cleanUp = async () => {
    ending = true;
    for (const app of Object.values(labs)) await app.close().catch((e: unknown) => console.error(`WARN the lab app not stopped: ${firstLineOf(messageOf(e))}`));
  };
  onInterrupt(process, cleanUp, (code) => process.exit(code), (line) => console.error(line), 'stopping the lab apps');
  const from = performance.now();
  const kept = ({ judged, answer }: LegAnswer) => writeAnswer(out, { leg: l.leg, device, secs: Math.round((performance.now() - from) / 1000), judged, ...answer });
  let line: string;
  try {
    const answer = await l.run({ serial, labs, over: () => ending || performance.now() - from > l.secs * 1000, kept });
    // Cut short by an interrupt: no record, and the exit is the interrupt's.
    if (ending) return await new Promise<never>(() => undefined);
    kept(answer);
    const subs = hostPaths({ repo, tmp: tmpdir(), home: homedir(), real: realpathSync }, [[out, '<out>']]);
    const record = join(ANDROID_RECORDS, l.record(/API (\d+)/.exec(device)?.[1] ?? '-unknown'));
    const stored = keepBetter(out, join(repo, record), subs);
    console.log(`${l.leg}: this run's answer is ${join(out, 'answer.json')}; ${'left' in stored ? `${stored.left} in ${record}` : `kept, not committed, as ${join(record, 'answer.json')}`}`);
    line = verdictLine(l.label, answer.judged.verdict, firstLineOf(answer.judged.why));
  } catch (e) {
    line = verdictLine(l.label, 'INCONCLUSIVE', `the leg broke off: ${firstLineOf(messageOf(e))}`);
  }
  await cleanUp();
  console.log([SUMMARY_MARKER, device, line, `${SUMMARY_MARKER} end`].join('\n'));
  return exitOf([line]);
}
