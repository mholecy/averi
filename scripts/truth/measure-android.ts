import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.js';
import { refuseStaleApps } from './installed-apps.js';
import { AndroidLab, LAB_AVDS, pause } from './lab-device.js';
import { labId, type LabState } from './schema.js';

/**
 * The Android lab's measurements that no capture holds, for they act on the screen between two reads; each on the lab
 * emulator it is given (lab-device.ts#AndroidLab.guard), with this checkout's lab app on it (installed-apps.ts refuses
 * another), the raw dumps and `answer.json` left in `--out`:
 *
 * - `a192`: views-secure's three password fields and views-password-reveal's empty ones — the raw node empty, focused,
 *   typed (`7391`) at once and 3 s later, beside what the app holds.
 * - `a241`: views-nested — a raw tap at each target's centre, and which control logged it.
 *
 * - `a253`: averi's `clearText` against the same keys in two calls (measure-wipe.ts, which says its bound, exits and go).
 * - `a253-pair`: how short the pause between averi's two captures may be (measure-pair.ts).
 * - `a259`: how short a fill's wait between its focus tap and its first key may be (measure-focus.ts).
 *
 *   npm run truth:measure:android -- --serial <lab emulator> --leg a192|a241 --out <dir>
 *   npm run truth:measure:android -- --serial <lab emulator> --leg a253|a253-pair|a259 [--out <dir>]
 */

const TYPED = '7391';
const UNMASK_MS = 3000;
const SETTLE_MS = 800;

type Lab = Pick<AndroidLab, 'launch' | 'state' | 'adb' | 'tap' | 'describe'>;

const dump = async (lab: Lab): Promise<string> => (await lab.adb('exec-out', 'uiautomator', 'dump', '/dev/tty')).stdout;

/** The raw `<node …>` tag identified `id`, as dumped, or undefined. */
export const rawNode = (xml: string, id: string): string | undefined => xml.match(/<node [^>]*>/g)?.find((n) => n.includes(` resource-id="${id}"`));

/** The attributes that may tell an empty secure field from a typed one, as dumped. */
export const secureAttributes = (raw: string | undefined): Record<string, string> | undefined =>
  raw === undefined ? undefined : Object.fromEntries([...raw.matchAll(/ (text|password|hint|focused|content-desc)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** The centre of a raw node's `bounds="[l,t][r,b]"`. */
export function centreOf(raw: string): { x: number; y: number } {
  const [l, t, r, b] = (raw.match(/ bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/) ?? []).slice(1).map(Number);
  if (b === undefined) throw new Error(`no bounds in ${raw}`);
  return { x: (l + r) / 2, y: (t + b) / 2 };
}

async function found(lab: Lab, id: string): Promise<{ xml: string; raw: string }> {
  const xml = await dump(lab);
  const raw = rawNode(xml, id);
  if (raw === undefined) throw new Error(`${id} is not in the dump`);
  return { xml, raw };
}

async function a192(lab: Lab, write: (file: string, text: string) => void): Promise<unknown[]> {
  const readings: unknown[] = [];
  for (const [cell, tags] of [['views-secure', ['word', 'dots', 'none']], ['views-password-reveal', ['view.empty', 'compose.empty']]] as const) {
    for (const tag of tags) {
      const id = labId(cell, tag);
      await lab.launch(cell);
      const reading: Record<string, unknown> = {};
      const read = async (state: string) => {
        const xml = await dump(lab);
        write(`${cell}.${tag}.${state}.xml`, xml);
        reading[state] = { ...secureAttributes(rawNode(xml, id)), holds: (await lab.state())?.fields?.[tag]?.value };
      };
      await read('empty');
      const at = centreOf((await found(lab, id)).raw);
      await lab.tap(at.x, at.y);
      await pause(SETTLE_MS);
      await read('focused');
      await lab.adb('shell', 'input', 'text', TYPED);
      await read('typed');
      await pause(UNMASK_MS);
      await read('later');
      readings.push({ cell, tag, ...reading });
    }
  }
  return readings;
}

const taps = (s: LabState | undefined): string[] => (s?.events ?? []).filter((e) => e.kind === 'tap').map((e) => e.tag);

async function a241(lab: Lab, write: (file: string, text: string) => void): Promise<unknown[]> {
  const cell = 'views-nested';
  const readings: unknown[] = [];
  for (const kind of ['view', 'compose']) {
    for (const row of ['inside', 'beside', 'handler', 'beneath']) {
      const tag = `${kind}.${row}`;
      await lab.launch(cell);
      const { xml, raw: target } = await found(lab, labId(cell, tag));
      if (readings.length === 0) write(`${cell}.xml`, xml);
      const at = centreOf(target);
      await lab.tap(at.x, at.y);
      await pause(SETTLE_MS);
      const over = rawNode(xml, labId(cell, `${tag}.over`));
      readings.push({ tag, tappedAt: at, overListed: over !== undefined, overClickable: over?.includes(' clickable="true"'), fired: taps(await lab.state()) });
    }
  }
  return readings;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { serial: { type: 'string' }, leg: { type: 'string' }, out: { type: 'string' } } });
  if (values.leg === 'a253') return (await import('./measure-wipe.js')).wipeMain({ serial: values.serial, out: values.out, repeat: process.env.REPEAT });
  if (values.leg === 'a253-pair') return (await import('./measure-pair.js')).pairMain({ serial: values.serial, out: values.out });
  if (values.leg === 'a259') return (await import('./measure-focus.js')).focusMain({ serial: values.serial, out: values.out });
  const legs = { a192, a241 } as const;
  const { serial, out } = values;
  const leg = values.leg as keyof typeof legs | undefined;
  if (serial === undefined || out === undefined || leg === undefined || !(leg in legs)) throw new Error('usage: measure-android.ts --serial <lab emulator> --leg a192|a241 --out <dir>, or --leg a253|a253-pair|a259 [--serial <lab emulator>] [--out <dir>]');
  const lab = new AndroidLab(serial, { avds: LAB_AVDS });
  const device = await lab.describe();
  await refuseStaleApps(['native'], { serial });
  mkdirSync(out, { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(out, file), text);
  const answer = { leg, device, readings: await legs[leg](lab, write) };
  write('answer.json', `${JSON.stringify(answer, null, 1)}\n`);
  console.log(JSON.stringify(answer, null, 1));
  return 0;
}

// Not awaited: the imports of measure-wipe.ts, measure-pair.ts and measure-focus.ts read this file, which must have ended its evaluation by then.
if (isMain(import.meta.url)) void main().then((code) => process.exit(code));
