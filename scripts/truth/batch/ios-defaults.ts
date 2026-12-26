import { basename, dirname, join } from 'node:path';
import { escapeRegExp } from '../../../src/util/regex.js';
import type { CallResult } from './bounded.js';
import { shellQuote } from './shell.js';
import { exitText, nameInLine, stepLine, verdictLine } from './words.js';

export const DOMAINS = ['com.apple.keyboard.preferences', 'com.apple.Preferences', 'com.apple.Accessibility'] as const;

export const LAB_WDA_PORT = 8120;

/** Read only: no batch writes this domain. */
export const PROTECTED = { domain: 'com.apple.launchservices.schemeapproval', key: 'com.apple.CoreSimulator.CoreSimulatorBridge-->sk.finportal.myport' } as const;

const PROTECTED_SHORT = PROTECTED.key.slice(PROTECTED.key.indexOf('-->'));

export const HAND_PREFIX = 'D43 (iOS): ';
export const LATE_HAND_PREFIX = 'D43 (iOS, changed after the restore — a late writer): ';

export const RESTORE_LABEL = 'D43 WDA-window restore';
export const COMPARE_LABEL = 'D43 WDA-window compare';
export interface DomainLabels {
  restore: string;
  compare: string;
  backup: string;
  hand: string;
  lateHand: string;
}
export const D43_LABELS: DomainLabels = { restore: RESTORE_LABEL, compare: COMPARE_LABEL, backup: 'D43 backup', hand: HAND_PREFIX, lateHand: LATE_HAND_PREFIX };
export const domainLabels = (id: string): DomainLabels => ({
  restore: `${id} window restore`,
  compare: `${id} window compare`,
  backup: `${id} backup`,
  hand: `${id} (iOS): `,
  lateHand: `${id} (iOS, changed after the restore — a late writer): `,
});
export const COMPARE_VALUE_CHARS = 60;

/**
 * `t`: the plist type; `c`: the value as canonical JSON, its keys sorted; `v`: a scalar's text for a typed `defaults
 * write`.
 */
export interface KeyVal {
  t: 'bool' | 'int' | 'float' | 'string' | 'data' | 'date' | 'dict' | 'array';
  c: string;
  v?: string;
}
/** null: the domain is absent, which diffMaps takes as equal to an empty one. */
export type DomainMap = Readonly<Record<string, KeyVal>> | null;
export interface KeyDiff {
  key: string;
  kind: 'changed' | 'missing' | 'extra';
}

const holds = (m: DomainMap, k: string) => m !== null && Object.hasOwn(m, k);

export function diffMaps(want: DomainMap, got: DomainMap): KeyDiff[] {
  const out: KeyDiff[] = [];
  for (const k of [...new Set([...Object.keys(want ?? {}), ...Object.keys(got ?? {})])].sort()) {
    if (!holds(got, k)) out.push({ key: k, kind: 'missing' });
    else if (!holds(want, k)) out.push({ key: k, kind: 'extra' });
    else if (want![k].t !== got![k].t || want![k].c !== got![k].c) out.push({ key: k, kind: 'changed' });
  }
  return out;
}

export const differText = (d: readonly KeyDiff[]): string => d.map((x) => `${x.key} ${x.kind}`).join(', ');

/**
 * Typed, for a WebDriverAgent runner's exit turns com.apple.Accessibility's bools into ints. Python's bool is an int,
 * so bool is asked first.
 */
export const TYPED_PY = `import plistlib,json,sys,base64,datetime
def enc(v):
    if isinstance(v,bool) or v is None: return v
    if isinstance(v,(int,float,str)): return v
    if isinstance(v,(bytes,bytearray)): return {"$data":base64.b64encode(v).decode()}
    if isinstance(v,datetime.datetime): return {"$date":v.isoformat()}
    if isinstance(v,dict): return {str(k):enc(x) for k,x in v.items()}
    if isinstance(v,(list,tuple)): return [enc(x) for x in v]
    return {"$other":repr(v)}
def typ(v):
    if isinstance(v,bool): return "bool"
    if isinstance(v,int): return "int"
    if isinstance(v,float): return "float"
    if isinstance(v,str): return "string"
    if isinstance(v,(bytes,bytearray)): return "data"
    if isinstance(v,datetime.datetime): return "date"
    if isinstance(v,dict): return "dict"
    return "array"
with open(sys.argv[1],"rb") as f: d=plistlib.load(f)
if not isinstance(d,dict): sys.exit("the top level is not a dictionary")
out={}
for k,v in d.items():
    e={"t":typ(v),"c":json.dumps(enc(v),sort_keys=True)}
    if e["t"]=="bool": e["v"]="true" if v else "false"
    elif e["t"] in ("int","string"): e["v"]=str(v)
    elif e["t"]=="float": e["v"]=repr(v)
    out[str(k)]=e
print(json.dumps(out,sort_keys=True))`;

const KEY_TYPES: ReadonlySet<string> = new Set(['bool', 'int', 'float', 'string', 'data', 'date', 'dict', 'array']);

export function typedMapOf(out: string): Record<string, KeyVal> | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    return 'its typed read is no JSON';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'its typed read is no map';
  for (const [k, kv] of Object.entries(parsed)) {
    const v = kv as Partial<KeyVal> | null;
    if (v === null || !KEY_TYPES.has(v.t as string) || typeof v.c !== 'string' || (v.v !== undefined && typeof v.v !== 'string')) return `its typed read holds no typed value for ${nameInLine(k)}`;
  }
  return parsed as Record<string, KeyVal>;
}

const VERBS: ReadonlySet<string> = new Set(['read', 'export', 'write', 'delete', 'import']);
const WRITTEN: ReadonlySet<string> = new Set(DOMAINS);

export function defaultsArgv(udid: string, args: readonly string[]): string[] {
  const verb = args[0] ?? '';
  if (!VERBS.has(verb)) throw new Error(`defaults ${JSON.stringify(verb)}: not a verb this module runs (${[...VERBS].join(', ')})`);
  const domain = args[1] ?? '';
  if (verb !== 'read' && !WRITTEN.has(domain)) {
    throw new Error(`defaults ${verb} ${JSON.stringify(domain)}: refused — only ${DOMAINS.join(', ')} are exported or written, each by its exact name; ${PROTECTED.domain} is read only`);
  }
  return ['simctl', 'spawn', udid, 'defaults', ...args];
}

const WRITE_FLAG = { bool: '-bool', int: '-int', float: '-float', string: '-string' } as const;
type WriteFlag = (typeof WRITE_FLAG)[keyof typeof WRITE_FLAG];
const flagOf = (kv: KeyVal): WriteFlag | undefined => (kv.v !== undefined && Object.hasOwn(WRITE_FLAG, kv.t) ? WRITE_FLAG[kv.t as keyof typeof WRITE_FLAG] : undefined);

export type RestoreAction = { op: 'write'; key: string; flag: WriteFlag; value: string } | { op: 'delete-key'; key: string } | { op: 'import' } | { op: 'delete-domain-then-import' };

/** `import` and `fallback` hold exit codes. */
export interface Performed {
  deleted: string[];
  wroteBack: string[];
  refused: string[];
  import?: number;
  fallback?: { delete: number; import: number };
}
export const noPerformed = (): Performed => ({ deleted: [], wroteBack: [], refused: [] });

interface Op<A extends RestoreAction> {
  args(a: A, domain: string, backupPath: string | null): string[][];
  record(a: A, codes: readonly number[], p: Performed): void;
}
type OpOf<K extends RestoreAction['op']> = Op<Extract<RestoreAction, { op: K }>>;

const OPS: { [K in RestoreAction['op']]: OpOf<K> } = {
  write: {
    args: (a, domain) => [['write', domain, a.key, a.flag, a.value]],
    record: (a, codes, p) => void (codes[0] === 0 ? p.wroteBack.push(a.key) : p.refused.push(`write ${a.key} (exit ${codes[0]})`)),
  },
  'delete-key': {
    args: (a, domain) => [['delete', domain, a.key]],
    record: (a, codes, p) => void (codes[0] === 0 ? p.deleted.push(a.key) : p.refused.push(`delete ${a.key} (exit ${codes[0]})`)),
  },
  import: {
    args: (_, domain, backupPath) => [['import', domain, backupPath!]],
    record: (_, codes, p) => void (p.import = codes[0]),
  },
  'delete-domain-then-import': {
    args: (_, domain, backupPath) => [['delete', domain], ['import', domain, backupPath!]],
    record: (_, codes, p) => void (p.fallback = { delete: codes[0], import: codes[1] }),
  },
};
const opOf = (a: RestoreAction): Op<RestoreAction> => OPS[a.op] as Op<RestoreAction>;

export const actionArgs = (a: RestoreAction, domain: string, backupPath: string | null): string[][] => opOf(a).args(a, domain, backupPath);

/** `done`: the stage after which `now` was read; none: right after the run. */
export interface RestoreInput {
  domain: string;
  backupPath: string | null;
  backup: DomainMap;
  now: DomainMap;
  done?: 'per-key' | 'import' | 'fallback';
  importExit?: number;
}
interface PlanParts {
  actions: RestoreAction[];
  differ: KeyDiff[];
  hand: string[];
}
export type RestorePlan = (PlanParts & { verdict: 'equal' }) | (PlanParts & { verdict: 'act'; stage: 'per-key' | 'import' | 'fallback' }) | (PlanParts & { verdict: 'NOT VERIFIED'; why: string });

/**
 * The domain is deleted only after an import that exited 0 and brought every backup key back beside extra ones: the
 * import merged. A domain absent before is never deleted or imported, only its keys are deleted.
 */
export function decideRestore(i: RestoreInput): RestorePlan {
  const differ = diffMaps(i.backup, i.now);
  if (differ.length === 0) return { verdict: 'equal', actions: [], differ, hand: [] };
  // A changed or missing key is one the backup holds, so `backup` and `backupPath` are set for it.
  const perKey: RestoreAction[] = [];
  const handCommands: string[] = [];
  let importNamed = false;
  for (const d of differ) {
    if (d.kind === 'extra') {
      perKey.push({ op: 'delete-key', key: d.key });
      handCommands.push(`defaults delete ${i.domain} ${shellQuote(d.key)}`);
      continue;
    }
    const kv = i.backup![d.key];
    const flag = flagOf(kv);
    if (flag !== undefined) {
      perKey.push({ op: 'write', key: d.key, flag, value: kv.v! });
      handCommands.push(`defaults write ${i.domain} ${shellQuote(d.key)} ${flag} ${shellQuote(kv.v!)}`);
    } else if (!importNamed) {
      importNamed = true;
      handCommands.push(`defaults import ${i.domain} ${shellQuote(i.backupPath!)}`);
    }
  }
  const parts = { differ, hand: handCommands };
  const stop = (why: string): RestorePlan => ({ verdict: 'NOT VERIFIED', actions: [], ...parts, why });
  if (i.done === undefined && perKey.length > 0) return { verdict: 'act', stage: 'per-key', actions: perKey, ...parts };
  if (i.done === undefined || i.done === 'per-key') {
    if (i.backupPath === null) return stop('absent before the run: its keys deleted one by one, the domain itself never deleted, and it still holds keys');
    return { verdict: 'act', stage: 'import', actions: [{ op: 'import' }], ...parts };
  }
  if (i.done === 'import') {
    if (i.importExit === 0 && differ.every((d) => d.kind === 'extra')) return { verdict: 'act', stage: 'fallback', actions: [{ op: 'delete-domain-then-import' }], ...parts };
    if (i.importExit !== 0) return stop(`defaults import exited ${i.importExit ?? '?'}: the domain not cleared`);
    return stop(`the import did not bring back ${differ.filter((d) => d.kind !== 'extra').map((d) => d.key).join(', ')}: it did not merge, so the domain not cleared`);
  }
  return stop('it still differs after defaults delete + defaults import');
}

export function performedText(domain: string, p: Performed): string {
  const out: string[] = [];
  if (p.wroteBack.length) out.push(`wrote back ${p.wroteBack.join(', ')} in ${domain}`);
  if (p.deleted.length) out.push(`deleted ${p.deleted.join(', ')} in ${domain}`);
  if (p.refused.length) out.push(`refused in ${domain}: ${p.refused.join(', ')}`);
  if (p.import !== undefined) out.push(`imported the whole backup into ${domain} (exit ${p.import})`);
  if (p.fallback !== undefined) out.push(`fell back to defaults delete ${domain} (exit ${p.fallback.delete}) + defaults import (exit ${p.fallback.import})`);
  return out.join('; ');
}

/** `io.read` must throw on a plist it cannot read: that is never an empty map. */
export async function restoreDomain(
  start: RestoreInput,
  io: { run(args: string[]): Promise<number>; read(): Promise<DomainMap> },
  performed: Performed = noPerformed(),
): Promise<{ equal: boolean; plan: RestorePlan; performed: Performed }> {
  let input = start;
  for (;;) {
    const plan = decideRestore(input);
    if (plan.verdict !== 'act') return { equal: plan.verdict === 'equal', plan, performed };
    for (const a of plan.actions) {
      const codes: number[] = [];
      for (const args of actionArgs(a, input.domain, input.backupPath)) codes.push(await io.run(args));
      opOf(a).record(a, codes, performed);
    }
    input = { ...input, now: await io.read(), done: plan.stage, importExit: performed.import };
  }
}

export interface DomainEntry {
  name: string;
  backup: string | null;
}

export interface DomainsState {
  dirty: boolean;
  udid: string;
  port: number;
  domains: DomainEntry[];
}

export const baseOf = (stateFile: string, domain: string): string => join(dirname(stateFile), `${basename(stateFile).replace(/\.json$/, '')}.${domain}`);

export const backupPathOf = (stateFile: string, domain: string): string => `${baseOf(stateFile, domain)}.backup.plist`;

export function stateIn(text: string | undefined): DomainsState | string {
  if (text === undefined) return 'it cannot be read';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'it is no JSON';
  }
  const st = parsed as Partial<DomainsState> | null;
  if (st === null || typeof st.dirty !== 'boolean' || typeof st.udid !== 'string' || !Array.isArray(st.domains)) return 'it is no state of the simulator domains';
  for (const d of st.domains as unknown[]) {
    const x = d as { name?: unknown; backup?: unknown } | null;
    if (x === null || typeof x.name !== 'string' || (x.backup !== null && typeof x.backup !== 'string')) return 'a domain in it has no name or backup';
  }
  // A state that misses a domain is refused whole: that domain would go unchecked.
  const names = (st.domains as DomainEntry[]).map((d) => d.name);
  if (names.length !== DOMAINS.length || DOMAINS.some((d) => !names.includes(d))) {
    return `it names ${names.length === 0 ? 'no domain' : names.map(nameInLine).join(', ')}, not the window's ${DOMAINS.join(', ')}, each once`;
  }
  return st as DomainsState;
}

/** The host's `defaults` and the simulator's say it alike. */
const notFoundSaid = (domain: string): RegExp => new RegExp(`\\bDomain '${escapeRegExp(domain)}' not found\\.`);

/** An absent domain and an empty one export alike; only `defaults read` tells them apart. */
export function absentIn(domain: string, r: CallResult): boolean | { why: string } {
  if (r.code === 0) return false;
  if (r.code === 1 && !r.timedOut && notFoundSaid(domain).test(r.err + r.out)) return true;
  return { why: `${domain} exported empty, and defaults read ${domain} cannot tell absent from empty: ${exitText(r)}` };
}

export type ProtectedRead = { state: 'value'; value: string } | { state: 'absent' } | { state: 'unreadable'; why: string };

/** A not-found that names another key is unexpected, so unreadable. */
const ABSENT_KEY = new RegExp(`Could not find key '${escapeRegExp(PROTECTED.key)}' in domain '${escapeRegExp(PROTECTED.domain)}'`);

export function protectedReadOf(r: CallResult): ProtectedRead {
  if (r.code === 0) return { state: 'value', value: r.out.replace(/\n+$/, '') };
  const said = r.err + r.out;
  if (r.code === 1 && !r.timedOut && (ABSENT_KEY.test(said) || notFoundSaid(PROTECTED.domain).test(said))) return { state: 'absent' };
  return { state: 'unreadable', why: exitText(r) };
}

const valueOf = (p: ProtectedRead): string | undefined => (p.state === 'value' ? p.value : undefined);

const shown = (p: ProtectedRead): string => (p.state === 'value' ? nameInLine(p.value) : p.state === 'absent' ? 'absent' : `unreadable (${p.why})`);

export function protectedLine(start: ProtectedRead, end: ProtectedRead): string {
  const what = `${PROTECTED.domain}'s ${PROTECTED_SHORT}`;
  const bothRead = start.state !== 'unreadable' && end.state !== 'unreadable';
  if (bothRead && valueOf(start) === valueOf(end)) return stepLine('OK', `${what} unchanged (${shown(start)}; read only)`);
  const said = `${shown(start)} at the start, ${shown(end)} at the end — no batch writes it: read it by hand (batch-5's backup stays read only)`;
  return bothRead ? stepLine('FAIL', `${what} CHANGED: ${said}`) : stepLine('ERROR', `${what} unread: ${said}`);
}

export const restoreFileLines = (prefix: string, udid: string, cmds: readonly string[]): string[] => cmds.map((c) => `${prefix}xcrun simctl spawn ${shellQuote(udid)} ${c}`);

export function domainHand(name: string, backupPath: string | null, planned: readonly string[]): string[] {
  if (planned.length > 0) return [...planned];
  if (backupPath === null) return [`defaults read ${name} (then defaults delete ${name} <key> for each key it holds; never the whole domain)`];
  return [`defaults import ${name} ${shellQuote(backupPath)}`];
}

export type DomainRestore = { name: string; backup: string | null; performed: Performed } & (
  | { readBackEqual: true; equalAfterRun: boolean }
  | { readBackEqual: false; differ: KeyDiff[]; why: string; hand: string[] }
);

export function domainPart(d: DomainRestore): string {
  const did = performedText(d.name, d.performed);
  if (d.readBackEqual) return d.equalAfterRun ? `${d.name} equal` : `${d.name} put back (${did})`;
  const keys = d.differ.length > 0 ? ` — keys differ: ${differText(d.differ)}` : '';
  return `${d.name} NOT equal to its backup${did === '' ? '' : ` after ${did}`}${keys} (${d.why})`;
}

export const restoredLine = (why: string, label = RESTORE_LABEL): string => verdictLine(label, 'OK', why);
export const notVerifiedLine = (why: string, label = RESTORE_LABEL): string => verdictLine(label, 'ERROR', `NOT VERIFIED — ${why}`);

export function shownValue(kv: KeyVal | undefined): string {
  if (kv === undefined) return 'absent';
  const c = [...nameInLine(kv.c)];
  return `${kv.t} ${c.length > COMPARE_VALUE_CHARS ? `${c.slice(0, COMPARE_VALUE_CHARS).join('')}…` : c.join('')}`;
}

export const changeText = (key: string, before: DomainMap, now: Readonly<Record<string, KeyVal>>): string => `${nameInLine(key)} ${shownValue(before?.[key])} → ${shownValue(now[key])}`;
