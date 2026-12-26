import { refusedLine, stepLine } from './words.js';

export type Selection = { ok: true; wanted: string[]; warnings: string[] } | { ok: false; errors: string[] };

export function selectBlocks(blocks: readonly string[], only: string | undefined): Selection {
  if (only === undefined || only === '') return { ok: true, wanted: [...blocks], warnings: [] };
  const named = only.split(/[\s,]/).filter((n) => n !== '');
  const warnings = [...new Set(named.filter((n) => !blocks.includes(n)))].map(
    (n) => stepLine('WARN', `ONLY names '${n}', which is not a block of this batch (${blocks.join(', ')}): ignored`),
  );
  const wanted = blocks.filter((b) => named.includes(b));
  if (wanted.length === 0) return { ok: false, errors: [...warnings, refusedLine(`ONLY=${only} names no block of this batch`)] };
  return { ok: true, wanted, warnings };
}

export interface CountKnob {
  default: number;
  min: number;
  max?: number;
  why?: string;
  unit?: string;
}

/** `pattern` is matched whole, anchors added. */
export interface TextKnob {
  default: string;
  pattern: RegExp;
  what: string;
}

export interface KnobSpec {
  counts?: Readonly<Record<string, CountKnob>>;
  texts?: Readonly<Record<string, TextKnob>>;
  atMost?: readonly { low: string; high: string; why: string }[];
}

export type KnobValues<S extends KnobSpec> = (S extends { counts: infer C } ? { [K in keyof C]: number } : unknown) &
  (S extends { texts: infer T } ? { [K in keyof T]: string } : unknown);

export type Knobs<S extends KnobSpec = KnobSpec> = { ok: true; values: KnobValues<S> } | { ok: false; errors: string[] };

const WHOLE = /^\d+$/;
const KNOB_NAME = /^[A-Z][A-Z0-9_]*$/;

const matchingWhole = (pattern: RegExp): RegExp => new RegExp(`^(?:${pattern.source})$`, pattern.flags);

const keepsRule = (k: CountKnob, v: number): boolean => Number.isSafeInteger(v) && v >= k.min && (k.max === undefined || v <= k.max);

function ruleOf(k: CountKnob): string {
  if (k.max === k.min + 1) return `${k.min} or ${k.max}`;
  const number = k.unit === undefined ? 'a whole number' : `a whole number of ${k.unit}`;
  const range = k.max === undefined ? `>= ${k.min}` : `from ${k.min} to ${k.max}`;
  return `${number} ${range} is needed${k.why === undefined ? '' : ` (${k.why})`}`;
}

function checkSpec(spec: KnobSpec): void {
  const names = [...Object.keys(spec.counts ?? {}), ...Object.keys(spec.texts ?? {})];
  for (const name of names) {
    if (!KNOB_NAME.test(name)) throw new Error(`knob name ${JSON.stringify(name)}: an env variable's name (A-Z, 0-9, _) is needed`);
    if (names.indexOf(name) !== names.lastIndexOf(name)) throw new Error(`knob ${name} is declared twice`);
  }
  for (const [name, k] of Object.entries(spec.counts ?? {})) {
    if (!keepsRule(k, k.default)) throw new Error(`${name}'s default ${k.default} breaks its own rule (${ruleOf(k)})`);
  }
  for (const [name, k] of Object.entries(spec.texts ?? {})) {
    if (/[gmy]/.test(k.pattern.flags)) throw new Error(`${name}'s pattern ${k.pattern} has the g, m or y flag: a knob's pattern holds no state and matches the whole value, not a line of it`);
    if (k.default !== '' && !matchingWhole(k.pattern).test(k.default)) throw new Error(`${name}'s default ${JSON.stringify(k.default)} breaks its own rule (${k.what})`);
  }
  for (const { low, high } of spec.atMost ?? []) {
    for (const n of [low, high]) if (spec.counts?.[n] === undefined) throw new Error(`atMost names ${n}, which is no count knob`);
  }
}

export function knobs<S extends KnobSpec>(spec: S, env: Readonly<Record<string, string | undefined>>): Knobs<S> {
  checkSpec(spec);
  const values: Record<string, number | string> = {};
  const counted = new Map<string, number>();
  const errors: string[] = [];
  const given = (name: string): string | undefined => (env[name] === '' ? undefined : env[name]);
  for (const [name, k] of Object.entries(spec.counts ?? {})) {
    const raw = given(name);
    const v = raw === undefined ? k.default : WHOLE.test(raw) ? Number(raw) : Number.NaN;
    if (keepsRule(k, v)) {
      values[name] = v;
      counted.set(name, v);
    } else errors.push(refusedLine(`${name}=${raw}: ${ruleOf(k)}`));
  }
  for (const [name, k] of Object.entries(spec.texts ?? {})) {
    const raw = given(name) ?? k.default;
    if (raw === '' || matchingWhole(k.pattern).test(raw)) values[name] = raw;
    else errors.push(refusedLine(`${name}=${raw}: ${k.what}`));
  }
  // A side already refused is NaN, which compares false: no second error.
  for (const { low, high, why } of spec.atMost ?? []) {
    const [l, h] = [counted.get(low) ?? Number.NaN, counted.get(high) ?? Number.NaN];
    if (l > h) errors.push(refusedLine(`${low}=${l} > ${high}=${h}: ${why}`));
  }
  return errors.length === 0 ? { ok: true, values: values as KnobValues<S> } : { ok: false, errors };
}
