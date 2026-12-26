import { median, type Spread } from './stats.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}

export type CountedSpread = Spread & { n: number };

export const spreadOf = (xs: readonly number[]): CountedSpread | undefined =>
  xs.length === 0 ? undefined : { n: xs.length, median: median(xs), min: Math.min(...xs), max: Math.max(...xs) };

export interface BaselineRunLike {
  repeat: number;
  status: string;
  wallMs: number;
}

/** A fresh server's first repeat carries one-time costs, so it is kept out of the warm spread. */
export interface TableCell {
  first?: number;
  warm?: CountedSpread;
  failed: number;
}

export function baselineCell(runs: readonly BaselineRunLike[]): TableCell {
  const ok = runs.filter((r) => r.status === 'ok');
  const first = ok.find((r) => r.repeat === 1)?.wallMs;
  const warm = spreadOf(ok.filter((r) => r.repeat > 1).map((r) => r.wallMs));
  return { ...(first !== undefined && { first }), ...(warm !== undefined && { warm }), failed: runs.length - ok.length };
}

export type LabAppKind = 'native' | 'react-native';

export interface HitTarget {
  kind: 'false-tapped' | 'control';
  app: LabAppKind;
  run: string;
  cell: string;
  target: string;
  id: string;
  point: Point;
  says: string;
}

export interface GoldenCheckLike {
  target: string;
  verb: string;
  kind: string;
  mismatch?: string;
  calls: readonly string[];
  says?: string;
}
export interface GoldenResultLike {
  recording: string;
  checks: readonly GoldenCheckLike[];
}

export const CONTROL_CELLS: readonly string[] = ['blur-menu-unhidden'];

const IDB_RECORDING = /^(ios(-rn)?-[^/]+)\/([a-z0-9-]+)\.idb\.json$/;
const IDB_TAP = /^idb ui tap (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)$/;

export function hitTargetsOf(results: readonly GoldenResultLike[], controlCells: readonly string[] = CONTROL_CELLS): HitTarget[] {
  const taps = results.flatMap((r) => {
    const m = IDB_RECORDING.exec(r.recording);
    if (m === null) return [];
    const [run, app, cell] = [m[1], m[2] === undefined ? ('native' as const) : ('react-native' as const), m[3]];
    return r.checks
      .filter((c) => c.verb === 'tap' && c.kind === 'Tapped')
      .map((c) => {
        const id = `lab.${cell}.${c.target}`;
        const call = c.calls.map((x) => IDB_TAP.exec(x)).find((x) => x !== null);
        if (call === undefined) throw new Error(`${id}: its golden check sent no idb ui tap`);
        const kind = c.mismatch === undefined ? ('control' as const) : ('false-tapped' as const);
        return { kind, app, run, cell, target: c.target, id, point: { x: Number(call[1]), y: Number(call[2]) }, says: c.says ?? '' };
      });
  });
  const falseCells = new Set(taps.filter((t) => t.kind === 'false-tapped').map((t) => t.cell));
  return [
    ...taps.filter((t) => t.kind === 'false-tapped'),
    ...taps.filter((t) => t.kind === 'control' && (falseCells.has(t.cell) || controlCells.includes(t.cell))),
  ];
}

export interface IdbElementLike {
  AXUniqueId?: string | null;
  frame?: Rect;
}

/** A cell's targets have ids of one capital letter; its other `lab.*` ids are its cover's. */
export const coverIdsOf = (capture: readonly IdbElementLike[], cell: string): string[] =>
  capture
    .map((e) => e.AXUniqueId)
    .filter((id): id is string => typeof id === 'string' && id.startsWith(`lab.${cell}.`) && !/^[A-Z]$/.test(id.slice(`lab.${cell}.`.length)));

export function coverUp(o: { ready: boolean; listed: readonly IdbElementLike[]; coverIds: readonly string[] }): { up: boolean; how: string } {
  const listed = new Set(o.listed.map((e) => e.AXUniqueId));
  const missing = o.coverIds.filter((id) => !listed.has(id));
  if (!o.ready) return { up: false, how: 'the lab never said ready' };
  if (missing.length > 0) return { up: false, how: `describe-all lists no ${missing.join(', ')}` };
  return { up: true, how: o.coverIds.length === 0 ? 'ready (idb lists no cover here)' : `ready; ${o.coverIds.join(', ')} listed` };
}

export const COVER_NOT_UP = 'unproven (cover not up)';

export interface HitElement {
  type: string | null;
  label: string | null;
  id: string | null;
  frame: Rect | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const rectOf = (v: unknown): Rect | null => {
  const r = v as Partial<Rect> | null | undefined;
  return r != null && [r.x, r.y, r.width, r.height].every((n) => typeof n === 'number') ? (r as Rect) : null;
};

export function parseDescribePoint(stdout: string): HitElement {
  let v: unknown;
  try {
    v = JSON.parse(stdout);
  } catch {
    throw new Error(`describe-point: not JSON: ${stdout.trim().slice(0, 200)}`);
  }
  const el = (Array.isArray(v) ? v[0] : v) as Record<string, unknown> | undefined;
  if (el === undefined || el === null || typeof el !== 'object') throw new Error(`describe-point: no element in ${stdout.trim().slice(0, 200)}`);
  return { type: text(el.type), label: text(el.AXLabel), id: text(el.AXUniqueId), frame: rectOf(el.frame) };
}

export type Named = 'target' | 'inside-target' | 'other' | 'nothing';
export const namesTarget = (n: Named): boolean => n === 'target' || n === 'inside-target';

const within = (a: Rect, b: Rect, slack = 0.5): boolean =>
  a.x >= b.x - slack && a.y >= b.y - slack && a.x + a.width <= b.x + b.width + slack && a.y + a.height <= b.y + b.height + slack;

export function namedBy(hit: HitElement | undefined, target: { id: string; frame?: Rect }): Named {
  if (hit === undefined || hit.type === 'Application') return 'nothing';
  if (hit.id === target.id) return 'target';
  if (hit.id === null && hit.frame !== null && target.frame !== undefined && within(hit.frame, target.frame)) return 'inside-target';
  return 'other';
}

export interface HitProbe {
  ms: number;
  named?: Named;
  hit?: HitElement;
  error?: string;
}

export interface HitResult {
  target: HitTarget;
  frame?: Rect;
  cli: HitProbe[];
  helper: HitProbe[];
  skipped?: string;
}

export type HitVerdict = 'sound' | 'unsound' | 'open' | 'false-refusal' | 'unproven';

export function hitVerdict(r: HitResult): HitVerdict {
  const probes = [...r.cli, ...r.helper];
  if (r.skipped !== undefined || probes.length === 0 || probes.some((p) => p.error !== undefined || p.named === undefined)) return 'unproven';
  const named = probes.map((p) => namesTarget(p.named!));
  if (r.target.kind === 'false-tapped') return named.some((n) => n) ? 'unsound' : 'sound';
  return named.every((n) => n) ? 'open' : 'false-refusal';
}

export const rectKey = (r: Rect): string => `${r.x},${r.y},${r.width},${r.height}`;

export interface TraceNode {
  label: string | null;
  identifier: string | null;
  rect: Rect;
  children: readonly TraceNode[];
}

/** `labels`: for a motion whose rows are listed with no identifier (sheet-long-list's). */
export function traceIds(tree: TraceNode, labels?: RegExp): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (n: TraceNode): void => {
    if (n.identifier?.startsWith('lab.') === true) out[n.identifier] = rectKey(n.rect);
    else if (n.identifier === null && labels !== undefined && n.label !== null && labels.test(n.label)) out[`label:${n.label}`] = rectKey(n.rect);
    n.children.forEach(walk);
  };
  walk(tree);
  return out;
}

export const tenths = (ms: number): number => Math.round(ms * 10) / 10;

export interface Trial {
  motion: string;
  cell: string;
  trial: number;
  trigger: [number, number];
  appMoved: boolean | null;
  reads: [number, number][];
  rects: Record<string, string>;
}

/**
 * A token per read: `-` absent, `.` the rect of the read before, `+` a rect not seen before, `(k)` the k-th rect seen
 * (from 0) again.
 */
export function encodeRects(perRead: readonly Readonly<Record<string, string>>[]): Record<string, string> {
  const ids = [...new Set(perRead.flatMap((r) => Object.keys(r)))].sort();
  return Object.fromEntries(
    ids.map((id) => {
      const seen: string[] = [];
      let prev: number | undefined;
      const tokens = perRead.map((r) => {
        const key = r[id];
        if (key === undefined) return (prev = undefined), '-';
        let k = seen.indexOf(key);
        const fresh = k === -1;
        if (fresh) k = seen.push(key) - 1;
        const token = fresh ? '+' : k === prev ? '.' : `(${k})`;
        prev = k;
        return token;
      });
      return [id, tokens.join('')];
    }),
  );
}

export function classesOf(t: Pick<Trial, 'reads' | 'rects'>): Record<string, number>[] {
  const out = t.reads.map((): Record<string, number> => ({}));
  for (const [id, s] of Object.entries(t.rects)) {
    const tokens = s.match(/\(\d+\)|[-.+]/g) ?? [];
    if (tokens.join('') !== s || tokens.length !== t.reads.length) throw new Error(`${id}: ${tokens.length} tokens for ${t.reads.length} reads (${s})`);
    let next = 0;
    let cur: number | undefined;
    tokens.forEach((c, k) => {
      if (c === '-') cur = undefined;
      else if (c === '+') cur = next++;
      else if (c !== '.') cur = Number(c.slice(1, -1));
      if (cur !== undefined) out[k][id] = cur;
    });
  }
  return out;
}

export const movedTrial = (t: Pick<Trial, 'reads' | 'rects'>): boolean => {
  const classes = classesOf(t);
  return Object.keys(t.rects).some((id) => movedId(classes, id));
};

export const wrongSettle = (classes: readonly Record<string, number>[], id: string, k: number): boolean =>
  classes.slice(k + 1).some((c) => c[id] !== undefined && c[id] !== classes[k][id]);

export const MOVING_PER_MOTION = 15;
export const CADENCES = [300, 500] as const;
/** A settle with less recorded time than this after it proves nothing: a later move could not have been seen. */
export const CENSOR_MS = 500;
export const JUDGED_MIN = 60;

export interface CadencePass {
  pollMs: number;
  settles: Record<string, number>;
  wrong: string[];
  moving: number;
  censored: number;
  judged: number;
  wrongJudged: number;
}

export const movedId = (classes: readonly Record<string, number>[], id: string): boolean =>
  new Set(classes.map((c) => c[id]).filter((c) => c !== undefined)).size > 1;

export const censoredAt = (reads: readonly [number, number][], k: number): boolean => reads[reads.length - 1][1] - reads[k][1] < CENSOR_MS;

export function movingTally(trials: readonly Pick<Trial, 'motion' | 'reads' | 'rects'>[], expected: readonly string[] = []): Record<string, number> {
  const moving: Record<string, number> = Object.fromEntries(expected.map((m) => [m, 0]));
  for (const t of trials) moving[t.motion] = (moving[t.motion] ?? 0) + (movedTrial(t) ? 1 : 0);
  return moving;
}

export interface CadenceJudgement {
  verdict: 'shorten' | 'keep' | 'unproven';
  why: string;
}

const sumOf = (r: Record<string, number>): number => Object.values(r).reduce((a, b) => a + b, 0);
const perMotionText = (r: Record<string, number>): string =>
  Object.entries(r)
    .map(([m, n]) => `${m} ${n}`)
    .join(', ');

export const judgedText = (p: CadencePass, trials: number): string =>
  `${p.wrongJudged} wrong in ${p.judged} moving, uncensored settles over ${trials} trials`;

export function cadenceJudgement(o: { trials: number; moving: Record<string, number>; short: CadencePass }): CadenceJudgement {
  const said = perMotionText(o.moving);
  const p = o.short;
  if (o.trials === 0) return { verdict: 'unproven', why: 'no trial recorded' };
  if (Object.values(o.moving).some((n) => n < MOVING_PER_MOTION)) return { verdict: 'unproven', why: `a motion seen moving fewer than ${MOVING_PER_MOTION} times: ${said}` };
  if (p.wrong.length > 0) return { verdict: 'keep', why: `${p.wrong.length} wrong settles at ${p.pollMs} ms (${p.wrong.join('; ')})` };
  if (p.judged < JUDGED_MIN) {
    return { verdict: 'unproven', why: `${judgedText(p, o.trials)} at ${p.pollMs} ms: under ${JUDGED_MIN} judged; moving trials ${said}` };
  }
  return { verdict: 'shorten', why: `${judgedText(p, o.trials)} at ${p.pollMs} ms; moving trials ${said}` };
}

export interface ChildSpec {
  block: 'idb' | 'wda';
  file: string;
  mode?: ProbeMode;
  repeat: number;
  part: keyof A41Parts;
  wipes?: true;
}
export const PROBE_MODES = ['hit-test', 'wda-cold', 'auto-tap', 'cadence'] as const;
export type ProbeMode = (typeof PROBE_MODES)[number];

/**
 * baseline-wda is the first of the wda block, so that it alone pays a WebDriverAgent build; auto-tap is the last, for
 * its `clearState` launch wipes the lab app.
 */
export const A41_CHILDREN = {
  'baseline-idb': { block: 'idb', file: 'baseline-idb.json', repeat: 8, part: 'baselineIdb' },
  'hit-test': { block: 'idb', file: 'hit-test.json', mode: 'hit-test', repeat: 3, part: 'hitTest' },
  'baseline-wda': { block: 'wda', file: 'baseline-wda.json', repeat: 8, part: 'baselineWda' },
  'wda-cold': { block: 'wda', file: 'wda-cold.json', mode: 'wda-cold', repeat: 5, part: 'wdaCold' },
  cadence: { block: 'wda', file: 'cadence-trace.json', mode: 'cadence', repeat: 20, part: 'cadence' },
  'auto-tap': { block: 'wda', file: 'auto-tap.json', mode: 'auto-tap', repeat: 5, part: 'autoTap', wipes: true },
} as const satisfies Record<string, ChildSpec>;
export type A41ChildName = keyof typeof A41_CHILDREN;
export const A41_CHILD_NAMES = Object.keys(A41_CHILDREN) as A41ChildName[];

export const clearsStateOn = (r: number, repeat: number): boolean => r === repeat;

/**
 * scripts/truth/batch/standing.ts#STANDING_EXIT's `unproven`, not imported: that would bring the batch runner into this
 * device-free module.
 */
export const PROBE_UNPROVEN_EXIT = 3;
export const cadenceExit = (trials: number): number => (trials === 0 ? PROBE_UNPROVEN_EXIT : 0);

export const childLog = (name: A41ChildName): string => `${name}.log`;

export const WDA_BUILD_LINE = /first WDA build for this Xcode version/;

export interface Step {
  ms: number;
  ok: boolean;
  reply: string;
  fellBack?: true;
}

export interface ColdRun {
  repeat: number;
  cold?: Step;
  warm?: Step;
  error?: string;
}

/** WebDriverAgent's cold start (3.1–3.6 s on the lab) and a margin. */
export const WAITED_GAP_MS = 4000;
export const WAITED_GAP_MIN_MS = 3500;

/** For information only, never the bar: load moves a fixed figure. */
export const LEG_A_BEFORE_A41D_MS = 7173;

export interface ForegroundRun {
  clearState: boolean;
  expected: { label: string; bundle: string };
  launch?: Step;
  label?: string;
  bundle?: string;
  fellBack?: true;
  error?: string;
}

export const foregroundOk = (f: ForegroundRun): boolean =>
  f.error === undefined && f.label === f.expected.label && f.bundle === f.expected.bundle;

/** The reply is 2-space indented JSON, then any note: the first `}` at column 0 closes the root. */
export function snapshotRootLabel(reply: string): string | undefined {
  const end = reply.indexOf('\n}');
  if (reply.startsWith('ERROR') || end < 0) return undefined;
  try {
    const label = (JSON.parse(reply.slice(0, end + 2)) as { label?: unknown }).label;
    return typeof label === 'string' ? label : undefined;
  } catch {
    return undefined;
  }
}

export interface AutoRun {
  repeat: number;
  launch?: Step;
  firstCold?: Step;
  openSettled?: boolean;
  warm: Step[];
  relaunch?: Step;
  firstWdaUp?: Step;
  catalogSettled?: boolean;
  warmCatalog?: Step;
  error?: string;
  waitedLaunch?: Step;
  waitedGapMs?: number;
  firstWaited?: Step;
  waitedError?: string;
  foreground?: ForegroundRun;
}

export interface HitRow {
  kind: HitTarget['kind'];
  id: string;
  point: Point;
  verdict: HitVerdict;
  named: string[];
  rules: (Named | 'error')[];
  cliMs?: number;
  helperMs?: number;
  skipped?: string;
}

export interface A41Report {
  meta: { commit?: string; device?: string; generated: string };
  missing: string[];
  unproven: string[];
  wdaBuilt?: boolean;
  table: { scenario: string; idb: TableCell; wda: TableCell }[];
  wdaCold?: { coldRead?: CountedSpread; warmRead?: CountedSpread; failed: number };
  autoTap?: {
    launch?: CountedSpread;
    relaunch?: CountedSpread;
    firstCold?: CountedSpread;
    firstWdaUp?: CountedSpread;
    warmCatalog?: CountedSpread;
    warm?: CountedSpread;
    firstWaited?: CountedSpread;
    waitedGap?: CountedSpread;
    firstTotal?: CountedSpread;
    waitedLaunch?: CountedSpread;
    waitedLaunches: { repeat: number; ms: number }[];
    firstTaps: { ok: number; n: number };
    waitedTaps: { ok: number; n: number };
    /** `n` and `clearState` count the launches after which the app in front was read; `unread` the others. */
    foreground: { ok: number; n: number; clearState: number; unread?: number; seen: string[] };
    fellBack: number;
    paidPush: number;
    catalogUnsettled: number;
    failed: number;
  };
  cadence?: { trials: number; moving: Record<string, number>; passes: CadencePass[]; judgement: CadenceJudgement };
  hitTest?: {
    rows: HitRow[];
    counts: { falseTapped: number; sound: number; unsound: number; unprovenFalse: number; controls: number; open: number; falseRefusal: number; unprovenControls: number };
    cli?: CountedSpread;
    helper?: CountedSpread;
  };
}

const ms = (n: number): string => `${Math.round(n)} ms`;
const spreadText = (s: CountedSpread, extras: readonly string[] = []): string =>
  `${ms(s.median)} (n ${s.n}, ${Math.round(s.min)}–${Math.round(s.max)}${extras.map((e) => `; ${e}`).join('')})`;
const orDash = (s: CountedSpread | undefined): string => (s === undefined ? '—' : spreadText(s));

function cellText(c: TableCell): string {
  const extras = [...(c.first !== undefined ? [`first ${Math.round(c.first)}`] : []), ...(c.failed > 0 ? [`${c.failed} failed`] : [])];
  return c.warm === undefined ? `— (${extras.join('; ') || 'no run'})` : spreadText(c.warm, extras);
}

const signed = (n: number): string => `${n >= 0 ? '+' : '−'}${Math.round(Math.abs(n))} ms`;
const diffOr = (x: CountedSpread | undefined, y: CountedSpread | undefined): string => (x === undefined || y === undefined ? '—' : signed(x.median - y.median));
const deltaOf = (row: A41Report['table'][number]): number | undefined =>
  row.idb.warm === undefined || row.wda.warm === undefined ? undefined : row.wda.warm.median - row.idb.warm.median;

function autoLines(a: NonNullable<A41Report['autoTap']>): string[] {
  const left = [
    ...(a.fellBack > 0 ? [`${a.fellBack} fell back to idb`] : []),
    ...(a.paidPush > 0 ? [`${a.paidPush} warm taps paid the push`] : []),
    ...(a.catalogUnsettled > 0 ? [`${a.catalogUnsettled} warm catalog taps on an unsettled catalog`] : []),
  ];
  const inTap = diffOr(a.firstCold, a.firstWdaUp);
  const inLaunch = diffOr(a.launch, a.relaunch);
  return [
    `auto, launch_app: ${orDash(a.launch)} (WDA stopped); relaunch: ${orDash(a.relaunch)} (WDA up)`,
    `auto, the catalog's open tap — first after launch_app (WDA stopped): ${orDash(a.firstCold)}; first after a relaunch, WDA up: ${orDash(a.firstWdaUp)}; warm: ${orDash(a.warmCatalog)}`,
    `auto, warm tap on open.A (another target, for information): ${orDash(a.warm)}`,
    `auto, WDA's bring-up in launch_app (launch_app − relaunch): ${inLaunch}; in the first tap (first − first with WDA up): ${inTap}`,
    `auto, the waited leg's launch_app (WDA stopped): ${orDash(a.waitedLaunch)}`,
    `auto, the same first tap ${orDash(a.waitedGap)} after launch_app replied (no read before it): ${orDash(a.firstWaited)}`,
    ...(left.length > 0 || a.failed > 0 ? [`auto, left out: ${[...left, ...(a.failed > 0 ? [`${a.failed} sessions with a failed step`] : [])].join('; ')}`] : []),
  ];
}

const okOf = (c: { ok: number; n: number }): string => `${c.ok}/${c.n}`;

function firstTapLines(r: A41Report): string[] {
  const a = r.autoTap;
  if (a === undefined) return ['first tap after launch_app: not measured'];
  const legA = legAAnswer(a, r.wdaCold).words;
  const legB = waitedTapAnswer(a).words;
  const f = a.foreground;
  const front = f.n === 0 ? 'not measured' : `${f.ok === f.n && foregroundJudged(f) ? 'yes' : 'no'}`;
  return [
    `first tap after launch_app (a, at once) — launch_app + the first tap ≤ relaunch (WDA up) + WDA cold start + the first tap with WDA up + 500 ms, and the first tap ≤ the first tap with WDA up + 500 ms: ${legA}; first tap ok ${okOf(a.firstTaps)}; before A41d ${LEG_A_BEFORE_A41D_MS} (probe-2, idle)`,
    `first tap after launch_app (b, ≥ ${WAITED_GAP_MIN_MS / 1000} s after it replied) ≤ the same tap warm + 500 ms: ${legB}; first tap ok ${okOf(a.waitedTaps)}`,
    `foreground after launch ok ${okOf(f)} (${f.clearState} clearState${unreadText(f)}; n ≥ 5 with one: ${front})${f.seen.length > 0 ? ` — read instead: ${f.seen.join('; ')}` : ''}`,
  ];
}

/** The bar is made of the same run's medians, not of a fixed figure: load moves them together (docs/adr/0046). */
function legAAnswer(a: NonNullable<A41Report['autoTap']>, cold: A41Report['wdaCold']): LegAnswer {
  const [total, relaunch, coldRead, wdaUp, first] = [a.firstTotal, a.relaunch, cold?.coldRead, a.firstWdaUp, a.firstCold];
  if (a.fellBack > 0) return fellBackAnswer(a.fellBack);
  if (total === undefined || relaunch === undefined || coldRead === undefined || wdaUp === undefined || first === undefined) {
    return { state: 'not-measured', words: 'not measured' };
  }
  const m = (x: CountedSpread): number => Math.round(x.median);
  const parts = [relaunch, coldRead, wdaUp].map(m);
  const bar = parts.reduce((x, y) => x + y, 500);
  const state = m(total) <= bar && m(first) <= m(wdaUp) + 500 ? 'yes' : 'no';
  return { state, words: `${state} (total ${m(total)} vs ${parts.join(' + ')} + 500 = ${bar}; tap ${m(first)} vs ${m(wdaUp)} + 500)` };
}

const fellBackAnswer = (n: number): LegAnswer => ({ state: 'unproven', words: `unproven (${n} auto steps fell back to idb: not WDA's taps)` });

interface LegAnswer {
  state: 'yes' | 'no' | 'unproven' | 'not-measured';
  words: string;
}

function waitedTapAnswer(a: NonNullable<A41Report['autoTap']>): LegAnswer {
  const [waited, warm, gap] = [a.firstWaited, a.warmCatalog, a.waitedGap];
  if (a.fellBack > 0) return fellBackAnswer(a.fellBack);
  if (waited === undefined || warm === undefined || gap === undefined) return { state: 'not-measured', words: 'not measured' };
  if (gap.min < WAITED_GAP_MIN_MS) {
    return { state: 'unproven', words: `unproven (a tap ${Math.round(gap.min)} ms after launch_app replied, under ${WAITED_GAP_MIN_MS})` };
  }
  const state = waited.median <= warm.median + 500 ? 'yes' : 'no';
  return { state, words: `${state} (${Math.round(waited.median)} vs ${Math.round(warm.median)} + 500)` };
}

type ForegroundLeg = NonNullable<A41Report['autoTap']>['foreground'];
const unreadText = (f: ForegroundLeg): string => (f.unread === undefined ? '' : `, ${f.unread} not read`);
const foregroundJudged = (f: ForegroundLeg): boolean => f.n >= 5 && f.clearState >= 1;

type TableSource = 'idb' | 'wda';

/** A measured `no` counts as proven. Three hit targets are unproven in every run, so the hit test is only when all are. */
export function unprovenOf(r: Pick<A41Report, 'cadence' | 'autoTap' | 'wdaCold' | 'hitTest'> & Partial<Pick<A41Report, 'table'>>, tablesRead: readonly TableSource[] = []): string[] {
  const out: string[] = [];
  const unmeasured = (r.table ?? []).flatMap((row) => tablesRead.filter((s) => row[s].warm === undefined).map((s) => `${row.scenario} on ${s}`));
  if (unmeasured.length > 0) out.push(`table (no warm repeat: ${unmeasured.join(', ')})`);
  const hits = r.hitTest?.rows;
  if (hits?.length === 0) out.push('hit test (no target probed)');
  else if (hits?.every((h) => h.verdict === 'unproven') === true) out.push(`hit test (none of its ${hits.length} targets read)`);
  if (r.cadence?.judgement.verdict === 'unproven') out.push(`cadence (${r.cadence.judgement.why})`);
  if (r.autoTap === undefined) return out;
  const a = legAAnswer(r.autoTap, r.wdaCold);
  if (a.state === 'unproven' || a.state === 'not-measured') out.push(`first tap (a) (${a.words})`);
  const b = waitedTapAnswer(r.autoTap);
  if (b.state === 'unproven' || b.state === 'not-measured') out.push(`first tap (b) (${b.words})`);
  const f = r.autoTap.foreground;
  if (!foregroundJudged(f)) out.push(`foreground (${f.n} launches, ${f.clearState} clearState${unreadText(f)}: n ≥ 5 with one needed)`);
  return out;
}

export function summaryLines(r: A41Report): string[] {
  const lines = [`A41 probe — ${r.meta.device ?? 'device not read'} — commit ${r.meta.commit?.slice(0, 8) ?? '?'} — ${r.meta.generated}`];
  if (r.missing.length > 0) lines.push(`MISSING: ${r.missing.join(', ')}`);
  if (r.unproven.length > 0) lines.push(`UNPROVEN: ${r.unproven.join('; ')}`);
  if (r.wdaBuilt === true) lines.push("WDA was built in this run: baseline-wda's first repeat and the run's length include the build");
  lines.push('', 'A41b — idb vs WDA, one session per source (warm median, n, range; first = the first repeat)');
  for (const row of r.table) {
    const d = deltaOf(row);
    lines.push(`${row.scenario} | idb ${cellText(row.idb)} | wda ${cellText(row.wda)} | wda−idb ${d === undefined ? '—' : signed(d)}`);
  }
  if (r.wdaCold === undefined) lines.push('WDA cold start: not measured');
  else {
    const c = r.wdaCold;
    lines.push(`WDA cold start, first read: ${orDash(c.coldRead)}; the read after it: ${orDash(c.warmRead)}${c.failed > 0 ? `; ${c.failed} failed` : ''}`);
  }
  if (r.autoTap === undefined) lines.push('auto, first tap after launch_app: not measured');
  else lines.push(...autoLines(r.autoTap));
  lines.push('', 'A41b acceptance');
  const tapRow = r.table.find((x) => x.scenario === 'tap');
  const tapDelta = tapRow === undefined ? undefined : deltaOf(tapRow);
  lines.push(
    `WDA tap median within 100 ms of idb's, one-sided (WDA no more than 100 ms slower; faster always passes): ${
      tapDelta === undefined ? 'not measured' : `${tapDelta <= 100 ? 'yes' : 'no'} (wda−idb ${signed(tapDelta)})`
    }`,
  );
  lines.push(...firstTapLines(r));
  lines.push('', `A41b cadence — WDA's settle replayed at ${CADENCES[0]} ms against its ${CADENCES[1]} (ADR 0040)`);
  if (r.cadence === undefined) lines.push('cadence: not measured');
  else {
    const c = r.cadence;
    lines.push(`trials: ${c.trials}; seen moving: ${perMotionText(c.moving)}`);
    for (const p of c.passes) {
      lines.push(
        `at ${p.pollMs} ms: ${judgedText(p, c.trials)} — of ${sumOf(p.settles)} settles (${perMotionText(p.settles)}), ${p.moving} of moving ids, ` +
          `${p.censored} censored (< ${CENSOR_MS} ms of reads after), ${p.wrong.length} wrong in all${p.wrong.length > 0 ? ` — ${p.wrong.join('; ')}` : ''}`,
      );
    }
    lines.push(`cadence: ${c.judgement.verdict} — ${c.judgement.why}`);
  }
  lines.push('', 'A41c — idb ui describe-point at the stroke point');
  if (r.hitTest === undefined) lines.push('A41c: not measured');
  else {
    const c = r.hitTest.counts;
    lines.push(`false-Tapped targets: ${c.falseTapped} — sound ${c.sound}, unsound ${c.unsound}, unproven ${c.unprovenFalse}`);
    lines.push(`controls (truly open): ${c.controls} — open ${c.open}, false refusals ${c.falseRefusal}, unproven ${c.unprovenControls}`);
    const lat = (x: CountedSpread | undefined) => (x === undefined ? '—' : `${ms(x.median)} (n ${x.n})`);
    lines.push(`describe-point latency: CLI ${lat(r.hitTest.cli)}, helper ${lat(r.hitTest.helper)}`);
    for (const row of r.hitTest.rows) {
      const said = row.skipped ?? row.named.map((n, i) => `${n} [${row.rules[i]}]`).join(' | ');
      lines.push(`  ${row.verdict.padEnd(13)} ${row.kind.padEnd(12)} ${row.id} at ${row.point.x},${row.point.y}: ${said}`);
    }
  }
  return lines;
}

export const A41B_SCENARIOS = ['tree', 'tap', 'fill', 'scroll', 'ensure-cold', 'ensure-warm'] as const;

interface MetaLike {
  described?: string;
  commit?: { head?: string };
}
interface BaselineLike {
  meta?: MetaLike;
  scenarios: { id: string; runs: BaselineRunLike[] }[];
}

export interface A41Parts {
  baselineIdb?: BaselineLike;
  baselineWda?: BaselineLike;
  wdaCold?: { meta?: MetaLike; runs: ColdRun[] };
  autoTap?: { meta?: MetaLike; runs: AutoRun[] };
  hitTest?: { meta?: MetaLike; helperReady: boolean; results: HitResult[] };
  /** `motions`: those the probe was to record; an older trace may lack them. */
  cadence?: { meta?: MetaLike; motions?: readonly { motion: string }[]; trials: Trial[]; passes: CadencePass[] };
}

const okMs = (steps: readonly (Step | undefined)[]): CountedSpread | undefined =>
  spreadOf(steps.filter((s): s is Step => s?.ok === true).map((s) => s.ms));
/** An `auto` step that fell back is idb's time, never WebDriverAgent's. */
const wdaOk = (s: Step | undefined): s is Step => s?.ok === true && s.fellBack !== true;
const wdaMs = (steps: readonly (Step | undefined)[]): CountedSpread | undefined => spreadOf(steps.filter(wdaOk).map((s) => s.ms));

const probeName = (path: string, p: HitProbe): string =>
  p.error !== undefined ? `${path} error: ${p.error}` : `${path} ${p.hit?.id ?? `${p.hit?.type ?? '?'} "${p.hit?.label ?? ''}"`}`;

function hitRow(r: HitResult): HitRow {
  const msOf = (ps: readonly HitProbe[]) => spreadOf(ps.filter((p) => p.error === undefined).map((p) => p.ms))?.median;
  const [cliMs, helperMs] = [msOf(r.cli), msOf(r.helper)];
  return {
    kind: r.target.kind,
    id: r.target.id,
    point: r.target.point,
    verdict: hitVerdict(r),
    named: [...r.cli.map((p) => probeName('cli', p)), ...r.helper.map((p) => probeName('helper', p))],
    rules: [...r.cli, ...r.helper].map((p) => p.named ?? 'error'),
    ...(cliMs !== undefined && { cliMs }),
    ...(helperMs !== undefined && { helperMs }),
    ...(r.skipped !== undefined && { skipped: r.skipped }),
  };
}

const tapsOk = (steps: readonly (Step | undefined)[]): { ok: number; n: number } => {
  const made = steps.filter((s): s is Step => s !== undefined);
  return { ok: made.filter((s) => s.ok).length, n: made.length };
};

/** The lab's own label with no bundle read, or the reverse, tells neither yes nor no. */
const frontRead = (f: ForegroundRun): boolean =>
  f.error === undefined &&
  (foregroundOk(f) || (f.label !== undefined && f.label !== f.expected.label) || (f.bundle !== undefined && f.bundle !== f.expected.bundle));

function foregroundOf(runs: readonly AutoRun[]): ForegroundLeg {
  const made = runs.flatMap((r) => (r.foreground === undefined ? [] : [r.foreground]));
  const read = made.filter(frontRead);
  const unread = made.length - read.length;
  return {
    ok: read.filter(foregroundOk).length,
    n: read.length,
    clearState: read.filter((f) => f.clearState).length,
    ...(unread > 0 && { unread }),
    seen: made.filter((f) => !foregroundOk(f)).map((f) => f.error ?? `${f.label ?? 'no label'} / ${f.bundle ?? 'no bundle'}${f.fellBack === true ? ' (idb)' : ''}`),
  };
}

function autoOf(runs: readonly AutoRun[]): NonNullable<A41Report['autoTap']> {
  const steps = (r: AutoRun) => [r.launch, r.firstCold, ...r.warm, r.relaunch, r.firstWdaUp, r.warmCatalog, r.waitedLaunch, r.firstWaited, r.foreground?.launch];
  const settledWarm = runs.filter((r) => r.openSettled === true).flatMap((r) => r.warm);
  const settledCatalog = runs.filter((r) => r.catalogSettled === true).map((r) => r.warmCatalog);
  return {
    ...spreadField('launch', okMs(runs.map((r) => r.launch))),
    ...spreadField('relaunch', okMs(runs.map((r) => r.relaunch))),
    ...spreadField('firstCold', wdaMs(runs.map((r) => r.firstCold))),
    ...spreadField('firstWdaUp', wdaMs(runs.map((r) => r.firstWdaUp))),
    ...spreadField('warmCatalog', wdaMs(settledCatalog)),
    ...spreadField('warm', wdaMs(settledWarm)),
    ...spreadField('firstWaited', wdaMs(runs.map((r) => r.firstWaited))),
    ...spreadField('waitedGap', spreadOf(runs.flatMap((r) => (r.waitedGapMs === undefined ? [] : [r.waitedGapMs])))),
    ...spreadField('firstTotal', spreadOf(runs.flatMap((r) => (wdaOk(r.launch) && wdaOk(r.firstCold) ? [r.launch.ms + r.firstCold.ms] : [])))),
    ...spreadField('waitedLaunch', okMs(runs.map((r) => r.waitedLaunch))),
    waitedLaunches: runs.flatMap((r) => (r.waitedLaunch?.ok === true ? [{ repeat: r.repeat, ms: r.waitedLaunch.ms }] : [])),
    firstTaps: tapsOk(runs.map((r) => r.firstCold)),
    waitedTaps: tapsOk(runs.map((r) => r.firstWaited)),
    foreground: foregroundOf(runs),
    fellBack: runs.flatMap(steps).filter((s) => s?.fellBack === true).length,
    paidPush: runs.filter((r) => r.openSettled === false).flatMap((r) => r.warm).length,
    catalogUnsettled: runs.filter((r) => r.catalogSettled === false && r.warmCatalog !== undefined).length,
    failed: runs.filter((r) => r.error !== undefined || r.waitedError !== undefined || steps(r).some((s) => s !== undefined && !s.ok)).length,
  };
}

function hitOf(h: NonNullable<A41Parts['hitTest']>): NonNullable<A41Report['hitTest']> {
  const rows = h.results.map(hitRow);
  const of = (kind: HitTarget['kind']) => rows.filter((r) => r.kind === kind);
  const count = (kind: HitTarget['kind'], v: HitVerdict) => of(kind).filter((r) => r.verdict === v).length;
  const latency = (path: 'cli' | 'helper') => spreadOf(h.results.flatMap((r) => r[path]).filter((x) => x.error === undefined).map((x) => x.ms));
  return {
    rows,
    counts: {
      falseTapped: of('false-tapped').length,
      sound: count('false-tapped', 'sound'),
      unsound: count('false-tapped', 'unsound'),
      unprovenFalse: count('false-tapped', 'unproven'),
      controls: of('control').length,
      open: count('control', 'open'),
      falseRefusal: count('control', 'false-refusal'),
      unprovenControls: count('control', 'unproven'),
    },
    ...spreadField('cli', latency('cli')),
    ...spreadField('helper', latency('helper')),
  };
}

const NO_PASS = (pollMs: number): CadencePass => ({ pollMs, settles: {}, wrong: [], moving: 0, censored: 0, judged: 0, wrongJudged: 0 });

export function reportOf(p: A41Parts, missing: readonly string[], generated: string, wdaBuilt?: boolean): A41Report {
  const metas = [p.baselineWda?.meta, p.baselineIdb?.meta, p.wdaCold?.meta, p.autoTap?.meta, p.hitTest?.meta, p.cadence?.meta];
  const commit = metas.find((m) => m?.commit?.head !== undefined)?.commit?.head;
  const device = metas.find((m) => m?.described !== undefined)?.described;
  const runsOf = (b: BaselineLike | undefined, id: string) => b?.scenarios.find((s) => s.id === id)?.runs ?? [];
  const report: A41Report = {
    meta: { ...(commit !== undefined && { commit }), ...(device !== undefined && { device }), generated },
    missing: [...missing],
    unproven: [],
    ...(wdaBuilt !== undefined && { wdaBuilt }),
    table: A41B_SCENARIOS.map((scenario) => ({ scenario, idb: baselineCell(runsOf(p.baselineIdb, scenario)), wda: baselineCell(runsOf(p.baselineWda, scenario)) })),
  };
  if (p.wdaCold !== undefined) {
    const runs = p.wdaCold.runs;
    report.wdaCold = {
      ...spreadField('coldRead', okMs(runs.map((r) => r.cold))),
      ...spreadField('warmRead', okMs(runs.map((r) => r.warm))),
      failed: runs.filter((r) => r.error !== undefined || r.cold?.ok !== true).length,
    };
  }
  if (p.autoTap !== undefined) report.autoTap = autoOf(p.autoTap.runs);
  if (p.cadence !== undefined) {
    const { trials, passes, motions = [] } = p.cadence;
    const moving = movingTally(trials, motions.map((m) => m.motion));
    const short = passes.find((x) => x.pollMs === CADENCES[0]) ?? NO_PASS(CADENCES[0]);
    report.cadence = { trials: trials.length, moving, passes, judgement: cadenceJudgement({ trials: trials.length, moving, short }) };
  }
  if (p.hitTest !== undefined) report.hitTest = hitOf(p.hitTest);
  report.unproven = unprovenOf(report, [...(p.baselineIdb !== undefined ? (['idb'] as const) : []), ...(p.baselineWda !== undefined ? (['wda'] as const) : [])]);
  return report;
}

const spreadField = <K extends string>(name: K, s: CountedSpread | undefined): Partial<Record<K, CountedSpread>> =>
  s === undefined ? {} : ({ [name]: s } as Record<K, CountedSpread>);
