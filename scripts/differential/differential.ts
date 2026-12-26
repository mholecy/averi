import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorMessage } from '../../src/util/error-message.js';
import { escapeRegExp } from '../../src/util/regex.js';
import { connectInProcess } from './connection.js';
import type { Platform, Recording, Screen } from './corpus.js';
import { resetClock, elapsedNow } from './clock.js';
import { deviceCalls, paintFrame, REPLAYED_APP, resetDevice, type DeviceProfile, type Paint } from './fake-device.js';
import { ANDROID_SERIAL, IOS_UDID, recordedAdapter, type Side } from './side.js';
import type { CellConfig } from '../truth/schema.js';

export type ToolName = 'ui_snapshot' | 'tap' | 'scroll_until' | 'swipe' | 'type_text' | 'assert' | 'launch_app';

export interface Call {
  tool: ToolName;
  args: Record<string, unknown>;
  paint?: Paint;
}

export interface Outcome {
  reply: string;
  device: string[];
}

export interface CallResult {
  recording: string;
  variant: string;
  call: Call;
  old: Outcome;
  new: Outcome;
}

export interface RecordingResult {
  recording: string;
  parser: 'exercised' | 'not exercised';
  variants: string[];
  calls: number;
  perTool: Record<string, { calls: number; diffs: number; ms: number }>;
  unmodelled: Record<string, number>;
  /** The first ui_snapshot failed on both sides: no target was found to compare. */
  unread?: true;
  diffs: CallResult[];
  all?: CallResult[];
}

export interface Options {
  cap?: number;
  tools?: ReadonlySet<ToolName>;
  keepAll?: boolean;
}

interface Variant {
  name: string;
  profile: DeviceProfile;
  dismiss?: unknown[];
  tools: ReadonlySet<ToolName>;
  asserts?: readonly AssertKind[];
  targets?: number;
}

type AssertKind = 'element' | 'color' | 'ocr';

export const TOOLS: ReadonlySet<ToolName> = new Set(['ui_snapshot', 'tap', 'scroll_until', 'swipe', 'type_text', 'assert', 'launch_app']);
const SCREENLESS: ReadonlySet<ToolName> = new Set(['tap', 'assert']);
const GUARDED: ReadonlySet<ToolName> = new Set(['tap']);
const KEYBOARD: ReadonlySet<ToolName> = new Set(['tap', 'scroll_until']);
const PIXELS: ReadonlySet<ToolName> = new Set(['tap', 'assert']);
const SUBSET = 3;

const DEFAULT_SCREEN: Record<Platform, Screen> = { ios: { width: 402, height: 874 }, android: { width: 1080, height: 2220 } };
const OTHER_SCREEN: Record<Platform, Screen> = { ios: { width: 430, height: 932 }, android: { width: 1080, height: 2400 } };
/** A screenshot's pixels per tree unit. */
const REAL_SCALE: Record<Platform, number> = { ios: 3, android: 1 };

const scaled = (s: Screen, k: number): Screen => ({ width: Math.round(s.width * k), height: Math.round(s.height * k) });

/** Frames are half-size except in `real scale`: decoding the PNG is most of a pixel assert's cost. */
function variantsOf(recording: Recording, snapshot: Snapshot): Variant[] {
  const screen = recording.screen ?? DEFAULT_SCREEN[recording.platform];
  const p = recording.platform;
  const frame = scaled(screen, 0.5);
  const app = recording.app;
  const costly: Variant[] = [
    { name: 'real scale', profile: { platform: p, screen, frame: scaled(screen, REAL_SCALE[p]), ...(app !== undefined && { app }) }, tools: PIXELS, asserts: ['color'], targets: SUBSET },
    { name: 'other screen', profile: { platform: p, screen: OTHER_SCREEN[p], frame: scaled(OTHER_SCREEN[p], 0.5), ...(app !== undefined && { app }) }, tools: PIXELS, asserts: ['color'], targets: SUBSET },
  ];
  if (p === 'android') {
    return [
      { name: 'keyboard hidden', profile: { platform: p, screen, frame, keyboard: 'hidden' }, tools: TOOLS },
      { name: 'keyboard shown', profile: { platform: p, screen, frame, keyboard: 'shown' }, tools: TOOLS },
      { name: 'keyboard floating', profile: { platform: p, screen, frame, keyboard: 'floating' }, tools: KEYBOARD },
      { name: 'API 36, keyboard shown', profile: { platform: p, screen, frame, keyboard: 'shown', displays: 'api36' }, tools: KEYBOARD },
      { name: 'no screen', profile: { platform: p, screen: undefined, frame, keyboard: 'hidden' }, tools: SCREENLESS },
      ...costly.map((v) => ({ ...v, profile: { ...v.profile, keyboard: 'hidden' as const } })),
    ];
  }
  const base = { platform: p, screen, frame, ...(app !== undefined && { app }) };
  const out: Variant[] = [
    { name: 'screen', profile: base, tools: TOOLS },
    { name: 'no screen', profile: { ...base, screen: undefined }, tools: SCREENLESS },
    ...costly,
  ];
  if (snapshot.keyboard) {
    out.push({ name: 'dismiss accessory', profile: base, dismiss: [{ accessory: true }], tools: GUARDED });
    if (snapshot.neutral !== undefined) {
      out.push({ name: `dismiss tap ${snapshot.neutral}`, profile: base, dismiss: [{ tap: { text: snapshot.neutral } }], tools: GUARDED });
    }
  }
  return out;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SnapNode {
  role?: string;
  label?: string | null;
  identifier?: string | null;
  value?: string | null;
  rect?: Rect;
  children?: SnapNode[];
}

interface Target {
  selector: string;
  /** None for a `value:` target: an element spec names no value. */
  element?: Record<string, string>;
  role: string;
  rect: Rect;
}

interface Snapshot {
  targets: Target[];
  shared: string[];
  keyboard: boolean;
  neutral?: string;
}

function* walk(n: SnapNode): Generator<SnapNode> {
  yield n;
  for (const c of n.children ?? []) yield* walk(c);
}

function tally(values: (string | null | undefined)[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return m;
}

function targetsOf(tree: SnapNode): { targets: Target[]; shared: string[]; keyboard: boolean; neutral?: string } {
  const nodes = [...walk(tree)];
  const textsOf = (n: SnapNode) => (n.label === n.value ? [n.label] : [n.label, n.value]);
  const ids = tally(nodes.map((n) => n.identifier));
  const texts = tally(nodes.flatMap(textsOf));
  const labels = tally(nodes.map((n) => n.label));
  const values = tally(nodes.map((n) => n.value));
  const roleTexts = tally(nodes.flatMap((n) => textsOf(n).map((t) => (t ? `${n.role} ${t}` : t))));
  const roleIds = tally(nodes.map((n) => (n.identifier ? `${n.role} ${n.identifier}` : null)));
  const quotable = (v: string | null | undefined): v is string => !!v && !v.includes('"');
  const targets: Target[] = [];
  let neutral: string | undefined;
  for (const n of nodes) {
    const role = n.role ?? '?';
    const rect = n.rect ?? { x: 0, y: 0, width: 0, height: 0 };
    const push = (selector: string, element?: Record<string, string>) => targets.push({ selector, ...(element !== undefined && { element }), role, rect });
    if (neutral === undefined && role === 'text' && quotable(n.label) && texts.get(n.label) === 1) neutral = n.label;
    if (quotable(n.identifier) && ids.get(n.identifier) === 1) push(`id:"${n.identifier}"`, { id: n.identifier });
    else if (quotable(n.label) && texts.get(n.label) === 1) push(`text:"${n.label}"`, { text: n.label });
    else if (quotable(n.label) && labels.get(n.label) === 1) push(`label:"${n.label}"`, { label: n.label });
    else if (quotable(n.value) && values.get(n.value) === 1) push(`value:"${n.value}"`);
    else if (quotable(n.label) && roleTexts.get(`${role} ${n.label}`) === 1) push(`role:${role} text:"${n.label}"`, { role, text: n.label });
    else if (quotable(n.identifier) && roleIds.get(`${role} ${n.identifier}`) === 1) push(`role:${role} id:"${n.identifier}"`, { role, id: n.identifier });
  }
  const shared = [...texts].filter(([t, k]) => k > 1 && !t.includes('"')).map(([t]) => t);
  return { targets, shared, keyboard: nodes.some((n) => n.role === 'keyboard'), ...(neutral !== undefined && { neutral }) };
}

function snapshotOf(oldReply: string, newReply: string): Snapshot {
  const parse = (reply: string): SnapNode | undefined => {
    try {
      const body = reply.split(BLOCK)[0];
      return JSON.parse(body.startsWith('ERROR ') ? '' : body) as SnapNode;
    } catch {
      return undefined;
    }
  };
  const sides = [parse(newReply), parse(oldReply)].filter((t): t is SnapNode => t !== undefined).map(targetsOf);
  const seen = new Set<string>();
  const targets: Target[] = [];
  for (const s of sides) for (const t of s.targets) if (!seen.has(t.selector)) seen.add(t.selector), targets.push(t);
  const shared = [...new Set(sides.flatMap((s) => s.shared))];
  return { targets, shared, keyboard: sides.some((s) => s.keyboard), ...(sides[0]?.neutral !== undefined && { neutral: sides[0].neutral }) };
}

/** The default budgets poll a tree that never changes until they run out: the same verdict, more rounds. */
const ASSERT_BUDGET_MS = 1_000;

/** A node covering 90 % of the screen or more is never taken: a colour assert on it samples the whole frame. */
export function spread<T extends { rect: { x: number; y: number; width: number; height: number } }>(targets: readonly T[], screen: Screen, n: number): T[] {
  const area = screen.width * screen.height;
  const small = targets.filter((t) => t.rect.width * t.rect.height < 0.9 * area);
  const chosen: T[] = [];
  for (let k = 0; k < n; k++) {
    const top = (screen.height * k) / n, bottom = (screen.height * (k + 1)) / n;
    const hit = small.find((t) => !chosen.includes(t) && t.rect.y + t.rect.height / 2 >= top && t.rect.y + t.rect.height / 2 < bottom);
    if (hit !== undefined) chosen.push(hit);
  }
  const rest = small.filter((t) => !chosen.includes(t));
  for (const i of [0, rest.length - 1, Math.floor((rest.length - 1) / 2)]) {
    if (chosen.length >= n || rest.length === 0) break;
    if (!chosen.includes(rest[i])) chosen.push(rest[i]);
  }
  return chosen;
}

function colourOf(i: number): { hex: string; rgb: readonly [number, number, number] } {
  const rgb = [(i * 67 + 31) % 256, (i * 131 + 199) % 256, (i * 29 + 7) % 256] as const;
  return { hex: `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase(), rgb };
}

function plan(platform: Platform, t: Target, i: number, tools: ReadonlySet<ToolName>, asserts: readonly AssertKind[], scale: number): Call[] {
  const calls: Call[] = [];
  if (tools.has('tap')) calls.push({ tool: 'tap', args: { platform, selector: t.selector } });
  if (tools.has('scroll_until')) {
    for (const direction of ['down', 'up']) calls.push({ tool: 'scroll_until', args: { platform, selector: t.selector, direction } });
    calls.push({ tool: 'scroll_until', args: { platform, selector: t.selector, direction: 'down', fully: true } });
  }
  if (tools.has('assert') && t.element !== undefined) {
    if (asserts.includes('element')) calls.push({ tool: 'assert', args: { platform, asserts: [{ element: t.element, timeout: ASSERT_BUDGET_MS }] } });
    if (asserts.includes('color')) {
      const { hex, rgb } = colourOf(i);
      const rect = { x: t.rect.x * scale, y: t.rect.y * scale, width: t.rect.width * scale, height: t.rect.height * scale };
      calls.push({ tool: 'assert', args: { platform, asserts: [{ element: t.element, color: { expected: hex }, timeout: ASSERT_BUDGET_MS }] }, paint: { rect, rgb } });
    }
    if (asserts.includes('ocr')) calls.push({ tool: 'assert', args: { platform, asserts: [{ element: t.element, ocr: { text: 'differential' }, timeout: ASSERT_BUDGET_MS }] } });
  }
  if (tools.has('type_text') && t.role === 'textfield') calls.push({ tool: 'type_text', args: { platform, selector: t.selector, text: '1' } });
  return calls;
}

function treeCalls(recording: Recording, tools: ReadonlySet<ToolName>, shared: readonly string[]): Call[] {
  const platform = recording.platform;
  const calls: Call[] = [];
  if (tools.has('swipe')) for (const direction of ['up', 'down']) calls.push({ tool: 'swipe', args: { platform, direction } });
  if (tools.has('tap') && tools.has('ui_snapshot')) for (const text of shared) calls.push({ tool: 'tap', args: { platform, selector: `text:"${text}"` } });
  if (tools.has('launch_app') && platform === 'ios' && recording.form === 'raw') calls.push({ tool: 'launch_app', args: { platform, appId: REPLAYED_APP } });
  return calls;
}

export const BLOCK = '\n⏎\n';

export interface Connection {
  call(call: Call, configPath: string): Promise<Outcome>;
  close(): Promise<void>;
}

const TEMP = new RegExp(`${escapeRegExp(tmpdir())}/[^\\s;:,)]*`, 'g');
const untemp = (s: string) => s.replace(TEMP, '<tmp>');

const imageOf = (b: Buffer) =>
  `${b.length >= 24 && b.readUInt32BE(12) === 0x49484452 ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : `${b.length} bytes`} sha1:${createHash('sha1').update(b).digest('hex').slice(0, 12)}`;

export async function connect(side: Side, recording: Recording, profile: DeviceProfile): Promise<Connection> {
  const adapter = recordedAdapter(side, recording, profile);
  const device = recording.platform === 'ios' ? IOS_UDID : ANDROID_SERIAL;
  const registry = side.registry({
    factory: () => adapter,
    discovery: async (platform) =>
      platform === recording.platform ? [{ id: device, platform, name: 'differential', osVersion: '0', state: 'booted' }] : [],
  });
  const { client, close } = await connectInProcess(side, registry, 'differential');
  return {
    async call(call, configPath) {
      resetDevice();
      if (call.paint !== undefined) paintFrame(call.paint);
      resetClock();
      let reply: string;
      try {
        const result = await client.callTool({ name: call.tool, arguments: { ...call.args, configPath } }, undefined, { timeout: 600_000 });
        const content = result.content as { type: string; text?: string; data?: string }[];
        const blocks = content.map((c) => (c.type === 'text' ? c.text ?? '' : c.type === 'image' ? `[image ${imageOf(Buffer.from(c.data ?? '', 'base64'))}]` : `[${c.type}]`));
        reply = untemp(`${result.isError === true ? 'ERROR ' : ''}${blocks.join(BLOCK)}`);
      } catch (e) {
        reply = `THROW ${(e as Error).message}`;
      }
      return { reply, device: deviceCalls() };
    },
    // Every reply is in by now: a failed close is reported, not thrown.
    close: () => close().catch((e: unknown) => console.error(`close: ${side.root} connection failed — ${errorMessage(e)}`)),
  };
}

/**
 * The folder must be removed by `remove`, not at exit: vitest stops its workers by a signal, which runs no exit
 * handler.
 */
export interface ReplayConfigs {
  configFor(recording: Recording, dismiss: unknown[] | undefined, cell?: CellConfig): Promise<string>;
  remove(): Promise<void>;
}

export function replayConfigs(): ReplayConfigs {
  let dir: Promise<string> | undefined;
  let configs = 0;
  return {
    async configFor(recording, dismiss, cell) {
      dir ??= mkdtemp(join(tmpdir(), 'averi-differential-'));
      const kind = recording.source === 'uiautomator' ? undefined : recording.source;
      const ios = { bundleId: REPLAYED_APP, ...(kind !== undefined && { treeSource: kind }), ...(dismiss !== undefined && { keyboardDismiss: dismiss }), ...cell?.ios };
      const android = { package: REPLAYED_APP, ...cell?.android };
      const path = join(await dir, `averi-${configs++}.yaml`);
      // JSON is YAML: the config needs no YAML writer.
      await writeFile(path, JSON.stringify({ app: { android, ios } }));
      return path;
    },
    async remove() {
      if (dir !== undefined) await rm(await dir, { recursive: true, force: true });
    },
  };
}

const failed = (reply: string): boolean => /^(ERROR|THROW) /.test(reply);

const same = (a: Outcome, b: Outcome) => a.reply === b.reply && a.device.length === b.device.length && a.device.every((c, i) => c === b.device[i]);

export async function compareRecording(recording: Recording, oldSide: Side, newSide: Side, opts: Options = {}): Promise<RecordingResult> {
  const configs = replayConfigs();
  try {
    return await compareUnder(configs, recording, oldSide, newSide, opts);
  } finally {
    await configs.remove();
  }
}

async function compareUnder(configs: ReplayConfigs, recording: Recording, oldSide: Side, newSide: Side, opts: Options): Promise<RecordingResult> {
  const tools = opts.tools ?? TOOLS;
  const result: RecordingResult = {
    recording: recording.id,
    parser: recording.form === 'raw' ? 'exercised' : 'not exercised',
    variants: [],
    calls: 0,
    perTool: {},
    unmodelled: {},
    diffs: [],
    ...(opts.keepAll && { all: [] }),
  };
  const both = async (variant: string, c: Connection, d: Connection, call: Call, configPath: string) => {
    const t0 = elapsedNow();
    const o = await c.call(call, configPath);
    const n = await d.call(call, configPath);
    const r: CallResult = { recording: recording.id, variant, call, old: o, new: n };
    result.calls++;
    const t = (result.perTool[call.tool] ??= { calls: 0, diffs: 0, ms: 0 });
    t.calls++;
    t.ms += elapsedNow() - t0;
    for (const line of [...o.device, ...n.device]) {
      if (!line.startsWith('UNMODELLED ')) continue;
      const m = / ×(\d+)$/.exec(line);
      const key = m === null ? line : line.slice(0, m.index);
      result.unmodelled[key] = (result.unmodelled[key] ?? 0) + (m === null ? 1 : Number(m[1]));
    }
    if (!same(o, n)) {
      t.diffs++;
      result.diffs.push(r);
    }
    result.all?.push(r);
    return r;
  };

  // The base variant first: its snapshot names the targets and whether the keyboard is in the tree.
  const base = variantsOf(recording, { targets: [], shared: [], keyboard: false })[0];
  const baseConfig = await configs.configFor(recording, undefined);
  let o = await connect(oldSide, recording, base.profile);
  let n = await connect(newSide, recording, base.profile);
  const snap = await both(base.name, o, n, { tool: 'ui_snapshot', args: { platform: recording.platform } }, baseConfig);
  if (failed(snap.old.reply) && failed(snap.new.reply)) result.unread = true;
  const snapshot = snapshotOf(snap.old.reply, snap.new.reply);
  const targets = snapshot.targets.slice(0, opts.cap ?? Infinity);

  for (const variant of variantsOf(recording, snapshot)) {
    const wanted = new Set([...variant.tools].filter((t) => tools.has(t)));
    if (wanted.size === 0) continue;
    result.variants.push(variant.name);
    if (variant.name !== base.name) {
      await o.close();
      await n.close();
      o = await connect(oldSide, recording, variant.profile);
      n = await connect(newSide, recording, variant.profile);
    }
    const config = variant.dismiss === undefined ? baseConfig : await configs.configFor(recording, variant.dismiss);
    if (variant.name !== base.name && wanted.has('ui_snapshot')) await both(variant.name, o, n, { tool: 'ui_snapshot', args: { platform: recording.platform } }, config);
    for (const call of treeCalls(recording, wanted, snapshot.shared)) await both(variant.name, o, n, call, config);
    const scale = variant.profile.frame.width / (variant.profile.screen ?? recording.screen ?? DEFAULT_SCREEN[recording.platform]).width;
    const screen = recording.screen ?? DEFAULT_SCREEN[recording.platform];
    const mine = variant.targets === undefined ? targets : spread(targets, screen, variant.targets);
    for (const [i, t] of mine.entries()) for (const call of plan(recording.platform, t, i, wanted, variant.asserts ?? ['element', 'color', 'ocr'], scale)) await both(variant.name, o, n, call, config);
  }
  await o.close();
  await n.close();
  return result;
}

const blur = (s: string) => s.replace(/"[^"]*"/g, '"…"').replace(/-?\d+(\.\d+)?/g, '#');

export function groupDiffs(diffs: readonly CallResult[]): [string, { count: number; trees: Set<string>; example: CallResult }][] {
  const groups = new Map<string, { count: number; trees: Set<string>; example: CallResult }>();
  for (const d of diffs) {
    const what = d.old.reply === d.new.reply ? 'device calls only' : `OLD ${blur(d.old.reply).slice(0, 400)}\n   NEW ${blur(d.new.reply).slice(0, 400)}`;
    const key = `${d.call.tool} — ${what}`;
    const g = groups.get(key) ?? { count: 0, trees: new Set<string>(), example: d };
    g.count++;
    g.trees.add(d.recording);
    groups.set(key, g);
  }
  return [...groups].sort((a, b) => b[1].count - a[1].count);
}
