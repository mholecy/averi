import { join } from 'node:path';
import type { Point } from '../../../src/adapters/types.js';
import { isDeviceCheckSimulator, LAB_WDA_PORT } from '../lab-device.js';
import type { CallResult } from './bounded.js';
import { HAND_PREFIX, RESTORE_LABEL } from './ios-defaults.js';
import { shellQuote } from './shell.js';
import { exitText, failedCall, firstLineOf, nameInLine, verdictLine } from './words.js';

export type Opened<T> = { ok: true; value: T } | { ok: false; why: string };

export const REBUILT = "this run's build installed";
export const NOT_REBUILT = 'not rebuilt';
export const RERUN_HINT = '(rerun with ONLY=lab,…)';

export const CATALOG_PATH = 'fixtures/apps/cells.json';

function labUdid(udid: string): string {
  if (isDeviceCheckSimulator(udid)) throw new Error(`${udid} is the device-check simulator: no lab process is ended by its name`);
  return udid;
}

/** Only the lab's own: device-check runs WebDriverAgent from its own derived data, averi-wda. */
export const wdaKillPatterns = (udid: string): string[] => ['DerivedData/averi-wda-lab([/ ]|$)', `Devices/${labUdid(udid)}/.*WebDriverAgentRunner`];

export const companionPattern = (udid: string): string => `idb_companion --udid ${labUdid(udid)}`;

/**
 * A pkill of the companion leaves its entry in idb's local list, and every later call for the udid trusts it and fails.
 * Never idb's kill: it ends every companion idb knows, device-check's too.
 */
export const disconnectArgv = (udid: string): string[] => ['disconnect', labUdid(udid)];

export const disconnectWarning = (r: CallResult): string | undefined => (failedCall(r) ? `idb's companion entry may be stale — idb disconnect: ${exitText(r)}` : undefined);

const STALE_SAID = /Failed to connect to companion/;
export const STALE_COMPANION_WHY = "idb's local list names a companion for this simulator that does not answer: most likely a stale entry";

export const idbFailText = (r: CallResult): string => `${exitText(r)}${STALE_SAID.test(r.err + r.out) ? ` — ${STALE_COMPANION_WHY}` : ''}`;

export function pkillOf(r: CallResult): { ended: boolean } | { why: string } {
  if (!r.timedOut && (r.code === 0 || r.code === 1)) return { ended: r.code === 0 };
  return { why: `pkill: ${exitText(r)}` };
}

export const LSOF_ARGV: readonly string[] = ['-t', '-n', '-P', '-sTCP:LISTEN', '-i', `tcp:${LAB_WDA_PORT}`];

export type PortRead = { state: 'free' } | { state: 'busy'; pids: number[] } | { state: 'unread'; why: string };

/** lsof exits 1 and prints nothing when nothing listens. */
export function portOf(r: CallResult): PortRead {
  if (r.code === 1 && !r.timedOut && `${r.out}${r.err}`.trim() === '') return { state: 'free' };
  if (failedCall(r)) return { state: 'unread', why: `lsof: ${exitText(r)}` };
  const lines = r.out.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length === 0 || !lines.every((l) => /^\d+$/.test(l))) return { state: 'unread', why: `lsof printed no pid: ${firstLineOf(r.out)}` };
  return { state: 'busy', pids: lines.map(Number) };
}

export function portPart(p: PortRead, killed: boolean): string {
  if (p.state === 'free') return `port ${LAB_WDA_PORT} free${killed ? ' (a listener killed)' : ''}`;
  if (p.state === 'busy') return `port ${LAB_WDA_PORT} still has a listener (pid ${p.pids.join(', ')})`;
  return `port ${LAB_WDA_PORT} not read (${p.why})`;
}

export const portHand = (udid: string): string =>
  `${HAND_PREFIX}first end the lab's WebDriverAgent (a runner still running undoes a restore at its exit): ${wdaKillPatterns(udid)
    .map((p) => `pkill -f ${shellQuote(p)}`)
    .join('; ')}; lsof ${LSOF_ARGV.join(' ')} | xargs kill`;

export const compareHand = (stateFile: string): string =>
  `${HAND_PREFIX}then read each domain back (defaults export) and compare it with its backup beside ${shellQuote(stateFile)}; only when every one is equal, set the state file's dirty to false`;

export const wdaHandOf = (udid: string, domainsHand: readonly string[], stateFile: string): string[] => [portHand(udid), ...domainsHand, compareHand(stateFile)];

export function wdaRestoredOf(r: { ok: boolean; line: string }, killed: boolean, hand: readonly string[]): { ok: boolean; line: string; hand: string[] } {
  return { ok: r.ok, line: `${r.line}; ${portPart({ state: 'free' }, killed)}`, hand: r.ok ? [] : [...hand] };
}

/** Nothing is restored while a runner may still run: it undoes a restore at its exit. */
export function wdaBlockedOf(port: PortRead, killed: boolean, hand: readonly string[]): { ok: false; line: string; hand: string[] } {
  const why = `NOT VERIFIED — ${portPart(port, killed)}: the domains not put back (a WebDriverAgent still running undoes a restore at its exit); the state file left dirty`;
  return { ok: false, line: verdictLine(RESTORE_LABEL, 'ERROR', why), hand: [...hand] };
}

export type OpenInAlert = { state: 'none' } | { state: 'found'; label: string; buttons: string[]; cancel: Point | undefined } | { state: 'unread'; why: string };

const OPEN_IN = /^Open in\b/;
const AX_FRAME = /\{\{([-\d.]+),\s*([-\d.]+)\},\s*\{([-\d.]+),\s*([-\d.]+)\}\}/;

type Element = Record<string, unknown> | null;
const text = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

function centreOf(e: NonNullable<Element>): Point | undefined {
  const f = e.frame as Record<string, unknown> | null | undefined;
  if (typeof f === 'object' && f !== null && ['x', 'y', 'width', 'height'].every((k) => typeof f[k] === 'number')) {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => f[k] as number);
    return { x: x + w / 2, y: y + h / 2 };
  }
  const m = AX_FRAME.exec(text(e.AXFrame));
  if (m === null) return undefined;
  const [x, y, w, h] = m.slice(1).map(Number);
  return { x: x + w / 2, y: y + h / 2 };
}

export function openInAlertOf(r: CallResult): OpenInAlert {
  if (failedCall(r)) return { state: 'unread', why: `idb ui describe-all: ${exitText(r)}` };
  let els: unknown;
  try {
    els = JSON.parse(r.out);
  } catch {
    // no JSON: unread, below
  }
  if (!Array.isArray(els)) return { state: 'unread', why: `idb ui describe-all printed no JSON list: ${firstLineOf(r.out)}` };
  const all = els as Element[];
  const alert = all.find((e) => OPEN_IN.test(text(e?.AXLabel)) || OPEN_IN.test(text(e?.AXValue))) as NonNullable<Element> | undefined;
  if (alert === undefined) return { state: 'none' };
  const buttons = all.filter((e): e is NonNullable<Element> => e?.type === 'Button');
  const cancel = buttons.find((e) => text(e.AXLabel).trim().toLowerCase() === 'cancel');
  return { state: 'found', label: text(alert.AXLabel) === '' ? text(alert.AXValue) : text(alert.AXLabel), buttons: buttons.map((b) => text(b.AXLabel)), cancel: cancel === undefined ? undefined : centreOf(cancel) };
}

export function cellsWhy(installed: string | undefined, catalog: string | undefined, where: string): string | undefined {
  if (catalog === undefined) return `main's catalog (${CATALOG_PATH}) could not be read`;
  if (installed === undefined) return `${where}'s cells.json could not be read`;
  return installed === catalog ? undefined : `${where}'s cells.json is not main's`;
}

export const JVM_DIR = '/Library/Java/JavaVirtualMachines';

export const jvmDirs = (home: string): string[] => [JVM_DIR, join(home, 'Library', 'Java', 'JavaVirtualMachines')];

export type JdkFrom = 'JAVA_HOME' | 'java_home' | 'JavaVirtualMachines';

export interface Jdk17 {
  home: string;
  from: JdkFrom;
  warning?: string;
}

export const jdkLine = (jdk: { home: string; from: JdkFrom }): string => `JDK 17: ${nameInLine(jdk.home)} (from ${jdk.from})`;

export interface JdkProbes {
  javaHomeEnv: string | undefined;
  javaHome(): Promise<CallResult>;
  jvms: readonly string[];
  list(dir: string): string[];
  release(home: string): string | undefined;
  javac(home: string): boolean;
}

export const says17 = (release: string): boolean => /^JAVA_VERSION="17[."]/m.test(release);

const notJdk17 = (home: string, p: JdkProbes): string | undefined => {
  const said = p.release(home);
  if (said === undefined) return 'its release file not read';
  if (!says17(said)) return 'its release says no 17';
  return p.javac(home) ? undefined : 'no bin/javac (a JRE)';
};

/** java_home finds nothing inside the agent's sandbox although a JDK is installed, hence the JVM folders. */
export async function jdk17Of(p: JdkProbes): Promise<Jdk17 | { why: string }> {
  const passed: string[] = [];
  const found = (home: string, from: JdkFrom): Jdk17 =>
    passed.length === 0 ? { home, from } : { home, from, warning: `${passed.join('; ')} — the build used the one from ${from}` };
  const env = p.javaHomeEnv ?? '';
  if (env !== '') {
    const why = notJdk17(env, p);
    if (why === undefined) return found(env, 'JAVA_HOME');
    passed.push(`JAVA_HOME '${env}': ${why}`);
  }
  const r = await p.javaHome();
  const home = failedCall(r) ? '' : r.out.trim();
  if (home === '') passed.push(`java_home -v 17 → nothing${failedCall(r) ? `: ${exitText(r)}` : ''}`);
  else {
    const why = notJdk17(home, p);
    if (why === undefined) return found(home, 'java_home');
    passed.push(`java_home -v 17 → '${home}': ${why}`);
  }
  for (const dir of p.jvms) {
    const jdks = p.list(dir).filter((e) => e.endsWith('.jdk')).sort();
    const nots: string[] = [];
    for (const jdk of jdks) {
      const jdkHome = join(dir, jdk, 'Contents', 'Home');
      const why = notJdk17(jdkHome, p);
      if (why === undefined) return found(jdkHome, 'JavaVirtualMachines');
      nots.push(`${jdk} (${why})`);
    }
    passed.push(jdks.length === 0 ? `${dir}: no *.jdk (or unreadable)` : `${dir}: no JDK 17 among ${nots.join(', ')}`);
  }
  return { why: `no JDK 17 (${[...(env === '' ? ['JAVA_HOME unset'] : []), ...passed].join('; ')})` };
}
