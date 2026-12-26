/**
 * averi runs some device calls side by side: `deviceMs` adds their times up, `deviceBusyMs` is their union, what the
 * agent waited for.
 */

export interface DeviceCall {
  /** `adb`, `simctl`, `idb`, `wda`, or `host` for a process that is not the device's. */
  kind: string;
  label: string;
  startMs: number;
  endMs: number;
  ok: boolean;
  pending?: true;
  via?: 'helper';
}

/** `ms` is the delay asked for, `endMs` when it fired or the window closed. */
export interface Sleep {
  ms: number;
  caller: string;
  startMs: number;
  endMs: number;
}

export interface Window {
  calls: DeviceCall[];
  sleeps: Sleep[];
}

export type Status = 'ok' | 'failed' | 'unavailable';

export interface Measured {
  wallMs: number;
  cpuMs: number;
  deviceCalls: number;
  calls: Record<string, number>;
  deviceMs: number;
  deviceBusyMs: number;
  hostCalls: number;
  hostMs: number;
  sleeps: number;
  sleptMs: number;
  /** Not clamped: a negative value says the window outran its wall clock. */
  unaccountedMs: number;
}

export interface Spread {
  median: number;
  min: number;
  max: number;
}

export interface Summary {
  runs: number;
  statuses: Partial<Record<Status, number>>;
  wallMs?: Spread;
  cpuMs?: Spread;
  deviceCalls?: Spread;
  deviceMs?: Spread;
  deviceBusyMs?: Spread;
  hostCalls?: Spread;
  hostMs?: Spread;
  sleeps?: Spread;
  sleptMs?: Spread;
  unaccountedMs?: Spread;
}

export function busyMs(intervals: readonly { startMs: number; endMs: number }[]): number {
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  if (sorted.length === 0) return 0;
  let total = 0;
  let { startMs: open, endMs: close } = sorted[0];
  for (const { startMs, endMs } of sorted.slice(1)) {
    if (startMs > close) {
      total += close - open;
      open = startMs;
      close = endMs;
    } else if (endMs > close) {
      close = endMs;
    }
  }
  return total + (close - open);
}

export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const spread = (xs: readonly number[]): Spread | undefined => (xs.length === 0 ? undefined : { median: median(xs), min: Math.min(...xs), max: Math.max(...xs) });
const length = (c: { startMs: number; endMs: number }) => c.endMs - c.startMs;

export function measure(window: Window, wallMs: number, cpuMs: number): Measured {
  const device = window.calls.filter((c) => c.kind !== 'host');
  const host = window.calls.filter((c) => c.kind === 'host');
  const calls: Record<string, number> = {};
  for (const c of window.calls) calls[c.kind] = (calls[c.kind] ?? 0) + 1;
  return {
    wallMs,
    cpuMs,
    deviceCalls: device.length,
    calls,
    deviceMs: sum(device.map(length)),
    deviceBusyMs: busyMs(device),
    hostCalls: host.length,
    hostMs: sum(host.map(length)),
    sleeps: window.sleeps.length,
    sleptMs: busyMs(window.sleeps),
    unaccountedMs: wallMs - busyMs([...window.calls, ...window.sleeps]),
  };
}

const NUMBERS = ['wallMs', 'cpuMs', 'deviceCalls', 'deviceMs', 'deviceBusyMs', 'hostCalls', 'hostMs', 'sleeps', 'sleptMs', 'unaccountedMs'] as const;

export function summarize(runs: readonly (Measured & { status: Status })[]): Summary {
  const statuses: Summary['statuses'] = {};
  for (const r of runs) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  const ok = runs.filter((r) => r.status === 'ok');
  const summary: Summary = { runs: runs.length, statuses };
  for (const key of NUMBERS) {
    const s = spread(ok.map((r) => r[key]));
    if (s !== undefined) summary[key] = s;
  }
  return summary;
}

export interface Breakdown {
  calls: { kind: string; label: string; count: number; ms: number }[];
  sleeps: { caller: string; count: number; ms: number }[];
}

export function breakdown(windows: readonly Window[]): Breakdown {
  const calls = new Map<string, { kind: string; label: string; count: number; ms: number }>();
  const sleeps = new Map<string, { caller: string; count: number; ms: number }>();
  for (const w of windows) {
    for (const c of w.calls) {
      const row = calls.get(c.label) ?? calls.set(c.label, { kind: c.kind, label: c.label, count: 0, ms: 0 }).get(c.label)!;
      row.count++;
      row.ms += length(c);
    }
    for (const s of w.sleeps) {
      const row = sleeps.get(s.caller) ?? sleeps.set(s.caller, { caller: s.caller, count: 0, ms: 0 }).get(s.caller)!;
      row.count++;
      row.ms += s.ms;
    }
  }
  const n = Math.max(1, windows.length);
  const perRun = <T extends { count: number; ms: number }>(rows: Iterable<T>) =>
    [...rows].map((r) => ({ ...r, count: r.count / n, ms: r.ms / n })).sort((a, b) => b.ms - a.ms);
  return { calls: perRun(calls.values()), sleeps: perRun(sleeps.values()) };
}

/**
 * Android's `adb exec-out screencap` is left out: the stall is iOS's. An iOS capture command missing here has its
 * stalls uncounted.
 */
export const SCREENSHOT_LABELS = ['simctl io screenshot', 'idb screenshot'] as const;
export type ScreenshotLabel = (typeof SCREENSHOT_LABELS)[number];
const isScreenshot = (c: DeviceCall) => (SCREENSHOT_LABELS as readonly string[]).includes(c.label);

/** `simctl io screenshot` is bimodal: 336–451 ms, or a stall of about 1 000 ms more. */
export const SCREENSHOT_STALL_MS = 900;

export function isScreenshotStall(c: DeviceCall): boolean {
  return isScreenshot(c) && completed(c) && length(c) > SCREENSHOT_STALL_MS;
}

const completed = (c: DeviceCall) => c.ok && c.pending !== true;

export interface ScenarioStalls {
  screenshots: number;
  stalls: number;
  failed: number;
  stallFreeRuns: number;
  stallFreeWallMs?: Spread;
}

const screenshots = (w: Window) => w.calls.filter(isScreenshot);

export interface TimedRun {
  status: Status;
  wallMs: number;
  window: Window;
}

/** A failed or pending screenshot may be a stall cut short, so its run does not count as stall-free. */
export function scenarioStalls(runs: readonly TimedRun[]): ScenarioStalls {
  const shots = runs.flatMap((r) => screenshots(r.window));
  const free = runs.filter((r) => r.status === 'ok' && screenshots(r.window).every((c) => completed(c) && !isScreenshotStall(c)));
  const wall = spread(free.map((r) => r.wallMs));
  return { screenshots: shots.length, stalls: shots.filter(isScreenshotStall).length, failed: shots.filter((c) => !completed(c)).length, stallFreeRuns: free.length, ...(wall ? { stallFreeWallMs: wall } : {}) };
}

export interface StallCounts {
  screenshots: number;
  stalls: number;
  failed: number;
  okMs?: Spread;
  stallMs?: Spread;
}

export interface OverallStalls extends StallCounts {
  thresholdMs: number;
  byLabel: Partial<Record<ScreenshotLabel, StallCounts>>;
}

function stallCounts(shots: readonly DeviceCall[]): StallCounts {
  const stalled = shots.filter(isScreenshotStall);
  const timed = shots.filter(completed);
  const okMs = spread(timed.filter((c) => !isScreenshotStall(c)).map(length));
  const stallMs = spread(stalled.map(length));
  const failed = shots.length - timed.length;
  return { screenshots: shots.length, stalls: stalled.length, failed, ...(okMs ? { okMs } : {}), ...(stallMs ? { stallMs } : {}) };
}

export function overallStalls(windows: readonly Window[]): OverallStalls {
  const shots = windows.flatMap(screenshots);
  const byLabel: OverallStalls['byLabel'] = {};
  for (const label of SCREENSHOT_LABELS) {
    const counts = shots.filter((c) => c.label === label);
    if (counts.length > 0) byLabel[label] = stallCounts(counts);
  }
  return { thresholdMs: SCREENSHOT_STALL_MS, ...stallCounts(shots), byLabel };
}
