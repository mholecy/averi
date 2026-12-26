import { loadavg } from 'node:os';
import { monotonicNow } from '../../src/util/clock.js';
import { type AndroidLab, LAB_APP, pause } from './lab-device.js';
import { LAB_CAROUSEL, onMidLine, PRE_DRAG_PX, PRE_DRAG_SETTLE_MS, preDragStroke, RECYCLER_FREE } from './live-carousel.js';

/**
 * Raw strokes on the carousel, drawn without averi, label the device's state beside a run (docs/adr/0044, its T16
 * amendment).
 */

export interface RawStroke {
  carry: number;
  ms: number;
}

export interface DeviceRound {
  pre: number;
  preMs: number;
  strokes: RawStroke[];
  load: string;
}

/** Px, of a 142-px stroke (docs/adr/0013, its T11 amendment). */
export const SHORT_CARRY_PX = 94;

export interface DeviceStateOf {
  state: 'short' | 'fast';
  short: number;
  strokes: number;
}

export function stateOf(rounds: readonly DeviceRound[]): DeviceStateOf {
  const carries = rounds.flatMap((r) => r.strokes.map((s) => s.carry));
  const short = carries.filter((c) => c <= SHORT_CARRY_PX).length;
  return { state: short * 4 >= carries.length ? 'short' : 'fast', short, strokes: carries.length };
}

export interface Frames {
  total: number;
  janky: number;
  p50: number;
  p90: number;
}

/** The line read whole from its start: not the legacy janky frames, nor a GPU percentile. */
const gfxNumber = (text: string, line: string): number | undefined => {
  const m = new RegExp(`^\\s*${line}: (\\d+)`, 'm').exec(text);
  return m === null ? undefined : Number(m[1]);
};

export function parseGfxinfo(text: string): Frames | undefined {
  const total = gfxNumber(text, 'Total frames rendered');
  const janky = gfxNumber(text, 'Janky frames');
  const p50 = gfxNumber(text, '50th percentile');
  const p90 = gfxNumber(text, '90th percentile');
  if (total === undefined || janky === undefined || p50 === undefined || p90 === undefined) return undefined;
  return { total, janky, p50, p90 };
}

export interface DeviceRead {
  t: string;
  rounds: DeviceRound[];
  frames?: Frames;
  /** Another value in the next read means the framework restarted. */
  startCount: string;
  hostLoad: string;
}

export type Side = 'before' | 'after';

export type DeviceLabel = { before: DeviceRead; after?: DeviceRead } | { error: string; side: Side; before?: DeviceRead };

const restarted = (before: DeviceRead, after: DeviceRead): string =>
  before.startCount === after.startCount ? '' : `, framework restarted (start count ${before.startCount} → ${after.startCount})`;
const stateText = (read: DeviceRead): string => {
  const { state, short, strokes } = stateOf(read.rounds);
  return `${state} ${short}/${strokes}`;
};
const p50Text = (read: DeviceRead): string => (read.frames === undefined ? 'unread' : `${read.frames.p50} ms`);

export function deviceLine(label: DeviceLabel): string {
  if ('error' in label) return `Device: ${label.before === undefined ? '' : `before ${stateText(label.before)} (frames p50 ${p50Text(label.before)}), `}unlabelled — ${label.error}`;
  const { before, after } = label;
  if (after === undefined) return 'Device: unlabelled — no read after the cases';
  const disagree = stateOf(before.rounds).state !== stateOf(after.rounds).state;
  return `Device: ${disagree ? 'DISAGREE — ' : ''}before ${stateText(before)}, after ${stateText(after)} (frames p50 ${p50Text(before)} → ${p50Text(after)})${restarted(before, after)}`;
}

/** 142 px left along the carousel's mid-line, from 80 % of its width. */
export const RAW_STROKE = { from: onMidLine(LAB_CAROUSEL, 0.8), to: onMidLine(LAB_CAROUSEL, 0.65), durationMs: 300 } as const;
export const LAUNCH_SETTLE_MS = 1_500;
export const STROKES_PER_ROUND = 4;
export const STROKE_SETTLE_MS = 1_500;
export const DEFAULT_ROUNDS = 4;

export type DeviceLab = Pick<AndroidLab, 'app' | 'launch' | 'swipe' | 'state' | 'adb'>;

export interface ReadOptions {
  rounds?: number;
  wait?: (ms: number) => Promise<unknown>;
  now?: () => number;
  elapsed?: () => number;
  hostLoad?: () => string;
}

const hostLoadavg = (): string => loadavg().map((l) => l.toFixed(2)).join(' ');

export async function readDevice(lab: DeviceLab, { rounds = DEFAULT_ROUNDS, wait = pause, now = Date.now, elapsed = monotonicNow, hostLoad = hostLoadavg }: ReadOptions = {}): Promise<DeviceRead> {
  if (rounds < 1) throw new Error(`a device read needs one round or more, not ${rounds}`);
  const pkg = LAB_APP[lab.app].package;
  const t = new Date(now()).toISOString();
  const shell = async (...args: string[]) => (await lab.adb('shell', ...args)).stdout.trim();
  const startCount = await shell('getprop', 'sys.system_server.start_count');
  const timed = async (stroke: () => Promise<void>) => {
    const start = elapsed();
    await stroke();
    return Math.round(elapsed() - start);
  };
  const read: DeviceRound[] = [];
  for (let i = 1; i <= rounds; i++) {
    const offset = async () => {
      const at = (await lab.state())?.offsets?.carousel;
      if (at === undefined) throw new Error(`round ${i}: the lab app reported no carousel offset`);
      return at;
    };
    await lab.launch(RECYCLER_FREE);
    await wait(LAUNCH_SETTLE_MS);
    const settled = await lab.state();
    if (settled === undefined) throw new Error(`round ${i}: the lab app's state file was unreadable after the launch`);
    const launched = settled.offsets?.carousel ?? 0;
    await shell('dumpsys', 'gfxinfo', pkg, 'reset');
    const pre = preDragStroke(LAB_CAROUSEL, PRE_DRAG_PX);
    const preMs = await timed(() => lab.swipe(pre.from, pre.to, pre.durationMs));
    await wait(PRE_DRAG_SETTLE_MS);
    const dragged = await offset();
    const strokes: RawStroke[] = [];
    let at = dragged;
    for (let n = 0; n < STROKES_PER_ROUND; n++) {
      const ms = await timed(() => lab.swipe(RAW_STROKE.from, RAW_STROKE.to, RAW_STROKE.durationMs));
      await wait(STROKE_SETTLE_MS);
      const next = await offset();
      strokes.push({ carry: next - at, ms });
      at = next;
    }
    read.push({ pre: dragged - launched, preMs, strokes, load: await shell('cat', '/proc/loadavg') });
  }
  const frames = parseGfxinfo(await shell('dumpsys', 'gfxinfo', pkg));
  await shell('am', 'force-stop', pkg);
  return { t, rounds: read, ...(frames !== undefined && { frames }), startCount, hostLoad: hostLoad() };
}

export type DeviceReadMode = 'read' | 'none';

export interface DeviceLabelling {
  read(side: Side): Promise<void>;
  label(): DeviceLabel;
}

/** The one guard: a read that fails becomes the label's error, never a throw, and nothing is read after it. */
export function deviceLabelling(
  lab: DeviceLab | undefined,
  selected: readonly { group: string }[],
  mode: DeviceReadMode,
  { note, ...options }: ReadOptions & { note?: (line: string) => void } = {},
): DeviceLabelling | undefined {
  if (lab === undefined || !selected.some((c) => c.group === 'carousel')) return undefined;
  const reads: Partial<Record<Side, DeviceRead>> = {};
  let error: { error: string; side: Side } | undefined = mode === 'none' ? { error: 'not read (--device-read none)', side: 'before' } : undefined;
  return {
    async read(side) {
      if (error !== undefined) return;
      note?.(`device: reading the state ${side} the cases`);
      try {
        reads[side] = await readDevice(lab, options);
      } catch (e) {
        error = { error: `${side}: ${e instanceof Error ? e.message : String(e)}`, side };
      }
    },
    label() {
      if (error !== undefined) return { ...error, ...(reads.before !== undefined && { before: reads.before }) };
      if (reads.before === undefined) return { error: 'no read before the cases', side: 'before' };
      return { before: reads.before, ...(reads.after !== undefined && { after: reads.after }) };
    },
  };
}
