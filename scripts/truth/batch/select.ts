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
  unit?: string;
}

export interface KnobSpec {
  counts?: Readonly<Record<string, CountKnob>>;
}

export type KnobValues<S extends KnobSpec> = S extends { counts: infer C } ? { [K in keyof C]: number } : unknown;

export type Knobs<S extends KnobSpec = KnobSpec> = { ok: true; values: KnobValues<S> } | { ok: false; errors: string[] };

const WHOLE = /^\d+$/;
const KNOB_NAME = /^[A-Z][A-Z0-9_]*$/;

const keepsRule = (k: CountKnob, v: number): boolean => Number.isSafeInteger(v) && v >= k.min && (k.max === undefined || v <= k.max);

function ruleOf(k: CountKnob): string {
  if (k.max === k.min + 1) return `${k.min} or ${k.max}`;
  const number = k.unit === undefined ? 'a whole number' : `a whole number of ${k.unit}`;
  const range = k.max === undefined ? `>= ${k.min}` : `from ${k.min} to ${k.max}`;
  return `${number} ${range} is needed`;
}

function checkSpec(spec: KnobSpec): void {
  for (const name of Object.keys(spec.counts ?? {})) {
    if (!KNOB_NAME.test(name)) throw new Error(`knob name ${JSON.stringify(name)}: an env variable's name (A-Z, 0-9, _) is needed`);
  }
  for (const [name, k] of Object.entries(spec.counts ?? {})) {
    if (!keepsRule(k, k.default)) throw new Error(`${name}'s default ${k.default} breaks its own rule (${ruleOf(k)})`);
  }
}

export function knobs<S extends KnobSpec>(spec: S, env: Readonly<Record<string, string | undefined>>): Knobs<S> {
  checkSpec(spec);
  const values: Record<string, number> = {};
  const errors: string[] = [];
  const given = (name: string): string | undefined => (env[name] === '' ? undefined : env[name]);
  for (const [name, k] of Object.entries(spec.counts ?? {})) {
    const raw = given(name);
    const v = raw === undefined ? k.default : WHOLE.test(raw) ? Number(raw) : Number.NaN;
    if (keepsRule(k, v)) values[name] = v;
    else errors.push(refusedLine(`${name}=${raw}: ${ruleOf(k)}`));
  }
  return errors.length === 0 ? { ok: true, values: values as KnobValues<S> } : { ok: false, errors };
}
