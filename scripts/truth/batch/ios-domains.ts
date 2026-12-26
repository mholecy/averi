import { basename } from 'node:path';
import { IosLab } from '../lab-device.js';
import { markDirty, type WindowSpec } from './abort.js';
import { execOf, type CallResult, type Run } from './bounded.js';
import { nodeFs, type BatchFs } from './io.js';
import {
  absentIn,
  backupPathOf,
  baseOf,
  changeText,
  D43_LABELS,
  decideRestore,
  defaultsArgv,
  diffMaps,
  domainHand,
  domainPart,
  DOMAINS,
  LAB_WDA_PORT,
  noPerformed,
  notVerifiedLine,
  PROTECTED,
  protectedReadOf,
  restoreDomain,
  restoredLine,
  restoreFileLines,
  stateIn,
  TYPED_PY,
  typedMapOf,
  type DomainEntry,
  type DomainLabels,
  type DomainMap,
  type DomainRestore,
  type DomainsState,
  type KeyDiff,
  type KeyVal,
  type ProtectedRead,
} from './ios-defaults.js';
import { shellQuote } from './shell.js';
import { exitText, firstLineOf, messageOf, nameInLine, stepLine, verdictLine } from './words.js';

/**
 * The state file is dirty from before the window's first change until every domain's read-back equals its backup;
 * compare marks it dirty again when a domain changed since.
 */

export const PLIST_SECS = 15;

export class LabSim {
  private constructor(
    readonly udid: string,
    readonly description: string,
    private readonly run: Run,
    readonly fs: BatchFs,
  ) {}

  static async open(udid: string, run: Run, fs: BatchFs = nodeFs): Promise<{ ok: true; sim: LabSim } | { ok: false; why: string }> {
    try {
      const description = await new IosLab(udid, { exec: execOf(run) }).guard();
      return { ok: true, sim: new LabSim(udid, description, run, fs) };
    } catch (e) {
      return { ok: false, why: `the lab guard refused ${nameInLine(udid)} (nothing was done to it): ${firstLineOf(messageOf(e))}` };
    }
  }

  using(run: Run): LabSim {
    return new LabSim(this.udid, this.description, run, this.fs);
  }

  defaults(args: readonly string[]): Promise<CallResult> {
    const argv = defaultsArgv(this.udid, args);
    return this.run('xcrun', argv);
  }

  plistlib(path: string): Promise<CallResult> {
    return this.run('python3', ['-I', '-c', TYPED_PY, path], { secs: PLIST_SECS });
  }
}

async function typedOf(sim: LabSim, path: string): Promise<{ map: Record<string, KeyVal> } | { why: string }> {
  const r = await sim.plistlib(path);
  if (r.code !== 0) return { why: `plistlib could not read ${nameInLine(basename(path))}: ${exitText(r)}` };
  const map = typedMapOf(r.out);
  return typeof map === 'string' ? { why: `${nameInLine(basename(path))}: ${map}` } : { map };
}

async function backupOf(sim: LabSim, entry: DomainEntry): Promise<{ map: DomainMap } | { why: string }> {
  if (entry.backup === null) return { map: null };
  const read = await typedOf(sim, entry.backup);
  return 'why' in read ? { why: `its backup: ${read.why}` } : read;
}

/** An absent domain exports an empty dictionary with exit 0, so the map never says absent. */
async function readDomain(sim: LabSim, domain: string, path: string): Promise<{ map: Record<string, KeyVal> } | { why: string }> {
  const r = await sim.defaults(['export', domain, path]);
  if (r.code === 0 && sim.fs.exists(path)) return typedOf(sim, path);
  return { why: `defaults export ${domain}: ${r.code === 0 ? 'exit 0 but no file written' : exitText(r)}` };
}

export function freshPathOf(fs: BatchFs, stateFile: string, domain: string, kind: 'after' | 'readback' | 'compare'): string {
  const base = `${baseOf(stateFile, domain)}.${kind}`;
  if (!fs.exists(`${base}.plist`)) return `${base}.plist`;
  let n = 2;
  while (fs.exists(`${base}-${n}.plist`)) n++;
  return `${base}-${n}.plist`;
}

export type Backup = { ok: true; state: DomainsState; line: string } | { ok: false; why: string };

/** A failure writes no state file: the window must not run then. */
export async function backup(sim: LabSim, stateFile: string, labels: DomainLabels = D43_LABELS): Promise<Backup> {
  if (sim.fs.exists(stateFile)) return { ok: false, why: `${nameInLine(stateFile)} is there already: a state file is never overwritten — no state written` };
  const domains: DomainEntry[] = [];
  for (const name of DOMAINS) {
    const path = backupPathOf(stateFile, name);
    if (sim.fs.exists(path)) return { ok: false, why: `${nameInLine(path)} is there already: a backup is never overwritten — no state written` };
    const read = await readDomain(sim, name, path);
    if ('why' in read) return { ok: false, why: `${read.why} — no state written` };
    const absent = Object.keys(read.map).length === 0 ? absentIn(name, await sim.defaults(['read', name])) : false;
    if (typeof absent === 'object') return { ok: false, why: `${absent.why} — no state written` };
    domains.push({ name, backup: absent ? null : path });
  }
  const state: DomainsState = { dirty: true, udid: sim.udid, port: LAB_WDA_PORT, domains };
  sim.fs.createExclusive(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  const said = domains.map((d) => `${d.name} ${d.backup === null ? 'absent' : 'exported'}`).join(', ');
  return { ok: true, state, line: stepLine('OK', `${labels.backup}: ${said}; state ${nameInLine(stateFile)} (dirty until the restore verifies)`) };
}

export type Restored =
  | { ok: true; line: string; domains: DomainRestore[] }
  | { ok: false; line: string; domains: DomainRestore[]; why: string; hand: string[] };

const nothingToDo = (why: string, label: string): Restored => ({ ok: true, line: restoredLine(`nothing to do (${why})`, label), domains: [] });

const notVerified = (why: string, hand: string[], label: string): Restored => ({ ok: false, line: notVerifiedLine(why, label), domains: [], why, hand });

/** Safe to run twice: the abort may run it after the block's own. */
export async function restore(sim: LabSim, stateFile: string, labels: DomainLabels = D43_LABELS): Promise<Restored> {
  const { fs } = sim;
  if (!fs.exists(stateFile)) return nothingToDo('no state file: the window backed nothing up, so changed nothing', labels.restore);
  const st = stateIn(fs.read(stateFile));
  const byHand = [`${labels.hand}compare the simulator's ${DOMAINS.join(', ')} with the .backup.plist files beside ${nameInLine(stateFile)}`];
  if (typeof st === 'string') return notVerified(`the state file ${nameInLine(stateFile)}: ${st}`, byHand, labels.restore);
  if (!st.dirty) return nothingToDo('the state file is clean', labels.restore);
  if (st.udid !== sim.udid) return notVerified(`the state file is for ${nameInLine(st.udid)}, not ${nameInLine(sim.udid)}`, byHand, labels.restore);
  const domains: DomainRestore[] = [];
  for (const entry of st.domains) domains.push(await restoreOne(sim, stateFile, entry));
  const parts = domains.map(domainPart);
  const restoreLines = domains.flatMap((d) => (d.readBackEqual ? [] : restoreFileLines(labels.hand, sim.udid, domainHand(d.name, d.backup, d.hand))));
  if (restoreLines.length === 0) {
    try {
      fs.replace(stateFile, JSON.stringify({ ...st, dirty: false }));
    } catch (e) {
      const why = `every domain equals its backup, but ${nameInLine(stateFile)} could not be cleared (${firstLineOf(messageOf(e))})`;
      return { ok: false, line: notVerifiedLine(why, labels.restore), domains, why, hand: byHand };
    }
    const allEqual = domains.every((d) => d.readBackEqual && d.equalAfterRun);
    return { ok: true, line: restoredLine(allEqual ? 'every domain equals its backup (nothing put back)' : parts.join(', '), labels.restore), domains };
  }
  const why = parts.join(', ');
  return { ok: false, line: notVerifiedLine(why, labels.restore), domains, why, hand: restoreLines };
}

async function restoreOne(sim: LabSim, stateFile: string, entry: DomainEntry): Promise<DomainRestore> {
  const { name, backup: backupPath } = entry;
  const performed = noPerformed();
  const failed = (why: string): DomainRestore => ({ name, backup: backupPath, performed, readBackEqual: false, differ: [], why, hand: [] });
  const before = await backupOf(sim, entry);
  if ('why' in before) return failed(before.why);
  const after = await readDomain(sim, name, freshPathOf(sim.fs, stateFile, name, 'after'));
  if ('why' in after) return failed(after.why);
  const equalAfterRun = diffMaps(before.map, after.map).length === 0;
  try {
    const r = await restoreDomain(
      { domain: name, backupPath, backup: before.map, now: after.map },
      {
        run: async (args) => (await sim.defaults(args)).code,
        read: async () => {
          const again = await readDomain(sim, name, freshPathOf(sim.fs, stateFile, name, 'readback'));
          if ('why' in again) throw new Error(`its read-back: ${again.why}`);
          return again.map;
        },
      },
      performed,
    );
    if (r.plan.verdict !== 'NOT VERIFIED') return { name, backup: backupPath, equalAfterRun, performed, readBackEqual: true };
    return { name, backup: backupPath, performed, readBackEqual: false, differ: r.plan.differ, why: r.plan.why, hand: r.plan.hand };
  } catch (e) {
    return failed(firstLineOf(messageOf(e)));
  }
}

export type Compared =
  | { name: string; outcome: 'unchanged' }
  | { name: string; outcome: 'changed'; differ: KeyDiff[]; changes: string[]; hand: string[] }
  | { name: string; outcome: 'unread'; why: string };

export interface Comparison {
  domains: Compared[];
  line: string;
  hand: string[];
}

function notCompared(why: string, labels: DomainLabels): Comparison {
  const said = `not compared: ${why}`;
  return { domains: DOMAINS.map((name) => ({ name, outcome: 'unread', why: said })), line: verdictLine(labels.compare, 'WARN', said), hand: [] };
}

/** The runner's exit can still write after the restore verified, hence this read. */
export async function compare(sim: LabSim, stateFile: string, labels: DomainLabels = D43_LABELS): Promise<Comparison> {
  const st = stateIn(sim.fs.read(stateFile));
  if (typeof st === 'string') return notCompared(`the state file ${nameInLine(stateFile)}: ${st}`, labels);
  if (st.dirty) return notCompared('the restore has not verified (the state file is dirty)', labels);
  if (st.udid !== sim.udid) return notCompared(`the state file is for ${nameInLine(st.udid)}, not ${nameInLine(sim.udid)}`, labels);
  const domains: Compared[] = [];
  for (const entry of st.domains) domains.push(await compareOne(sim, stateFile, entry));
  return comparison(sim, stateFile, domains, labels);
}

async function compareOne(sim: LabSim, stateFile: string, entry: DomainEntry): Promise<Compared> {
  const { name } = entry;
  const before = await backupOf(sim, entry);
  if ('why' in before) return { name, outcome: 'unread', why: before.why };
  const now = await readDomain(sim, name, freshPathOf(sim.fs, stateFile, name, 'compare'));
  if ('why' in now) return { name, outcome: 'unread', why: now.why };
  const plan = decideRestore({ domain: name, backupPath: entry.backup, backup: before.map, now: now.map });
  if (plan.verdict === 'equal') return { name, outcome: 'unchanged' };
  const changes = plan.differ.map((x) => changeText(x.key, before.map, now.map));
  return { name, outcome: 'changed', differ: plan.differ, changes, hand: domainHand(name, entry.backup, plan.hand) };
}

function comparison(sim: LabSim, stateFile: string, domains: Compared[], labels: DomainLabels): Comparison {
  const notUnchanged = domains.filter((d) => d.outcome !== 'unchanged');
  if (notUnchanged.length === 0) return { domains, line: verdictLine(labels.compare, 'OK', 'every domain still equals its backup after the end check'), hand: [] };
  let state: string;
  try {
    const marked = markDirty(sim.fs, stateFile);
    state = marked === 'marked' ? 'the state file marked dirty again' : `the state file could not be marked dirty (${marked})`;
  } catch (e) {
    state = `the state file could not be marked dirty (${firstLineOf(messageOf(e))})`;
  }
  const said = notUnchanged.map((d) => (d.outcome === 'changed' ? `${d.name}: ${d.changes.join(', ')}` : `${d.name} unread (${d.why})`)).join('; ');
  const restoreLines = notUnchanged.flatMap((d) =>
    d.outcome === 'changed'
      ? restoreFileLines(labels.lateHand, sim.udid, d.hand)
      : [`${labels.lateHand}${d.name} could not be compared: read it and compare it with its backup beside ${nameInLine(stateFile)} by hand`],
  );
  return { domains, line: verdictLine(labels.compare, 'WARN', `${said} — ${state}; the hand lines are in RESTORE`), hand: restoreLines };
}

export async function readProtected(sim: LabSim): Promise<ProtectedRead> {
  return protectedReadOf(await sim.defaults(['read', PROTECTED.domain, PROTECTED.key]));
}

export function domainsWindow(sim: LabSim, stateFile: string, opts: { block?: string; secs?: number; labels?: DomainLabels } = {}): WindowSpec {
  const labels = opts.labels ?? D43_LABELS;
  return {
    async restore(run) {
      const r = await restore(sim.using(run), stateFile, labels);
      return r.ok ? { ok: true, how: r.line } : { ok: false, why: r.line, hand: r.hand };
    },
    // A getter: the state file's domains as they are when asked.
    get hand() {
      const st = stateIn(sim.fs.read(stateFile));
      if (typeof st !== 'string') return st.domains.flatMap((d) => restoreFileLines(labels.hand, sim.udid, domainHand(d.name, d.backup, [])));
      return [
        ...(sim.fs.exists(stateFile) ? [`${labels.hand}the state file ${nameInLine(stateFile)} is unreadable: ${st}`] : []),
        `${labels.hand}the simulator settings not provably put back: compare ${DOMAINS.join(', ')} with the state file ${nameInLine(stateFile)} and the .backup.plist files beside it — a domain with a backup: xcrun simctl spawn ${shellQuote(sim.udid)} defaults import <domain> <its backup>; one absent before (backup null): defaults delete <domain> <key> for each key it holds, never the whole domain`,
      ];
    },
    stateFile,
    ...(opts.block !== undefined && { block: opts.block }),
    ...(opts.secs !== undefined && { secs: opts.secs }),
  };
}
