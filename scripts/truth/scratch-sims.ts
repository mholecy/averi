import { readFileSync } from 'node:fs';
import type { Run } from './batch/bounded.js';
import { endCompanion } from './batch/ios-lab.js';
import { pkillOf, wdaKillPatterns } from './batch/lab-lines.js';
import { exitText, failedCall } from './batch/words.js';
import { LAB_SIMULATOR_PREFIX, pause, simulatorsOf, type Simulator } from './lab-device.js';

/** Its name passes the lab guard, so it is refused by its udid. */
export const OWNER_LAB_SIMULATOR = 'D8DACDE6-6352-437C-AA22-86FB06275C3F';
export const SCRATCH_PREFIX = `${LAB_SIMULATOR_PREFIX}measure `;
/** The runtime the committed iOS truth was captured on. */
export const TRUTH_RUNTIME = '27.0';
/** Neither device-check's (8100, 8101) nor the lab's (8120). */
export const MEASURE_WDA_PORT = 8130;
/** What SpringBoard needs after bootstatus before it takes a launch. */
const BOOT_SETTLE_MS = 5000;

interface Runtime {
  identifier: string;
  version: string;
  platform?: string;
  isAvailable?: boolean;
}

export function notScratch(udid: string, name: string | undefined): string | undefined {
  if (udid.toUpperCase() === OWNER_LAB_SIMULATOR) return `${udid} is the owner's lab simulator: a measurement runs on simulators of its own`;
  if (name === undefined) return `no simulator ${udid} in simctl's list`;
  return name.startsWith(SCRATCH_PREFIX) ? undefined : `simulator ${udid} is "${name}", not a measurement's (${SCRATCH_PREFIX}…)`;
}

export function pickRuntime(runtimes: readonly Runtime[]): Runtime | undefined {
  const ios = runtimes.filter((r) => /SimRuntime\.iOS-\d+-\d+$/.test(r.identifier) && r.isAvailable !== false);
  const order = (a: Runtime, b: Runtime) => b.version.localeCompare(a.version, 'en', { numeric: true });
  return ios.find((r) => r.version === TRUTH_RUNTIME) ?? [...ios].sort(order)[0];
}

export async function listedSims(run: Run): Promise<Simulator[]> {
  const r = await run('xcrun', ['simctl', 'list', 'devices', '-j']);
  if (failedCall(r)) throw new Error(`simctl list devices: ${exitText(r)}`);
  return simulatorsOf(r.out);
}

export function registryUdids(file = '/tmp/idb/state'): string[] | undefined {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { udid: string }[]).map((e) => e.udid);
  } catch {
    return undefined;
  }
}

const PORT_ASKS = 20;
/** curl's exit when nothing listens. */
const CURL_REFUSED = 7;

async function killWda(run: Run, udid: string): Promise<string[]> {
  const [, runner] = wdaKillPatterns(udid);
  const whys: string[] = [];
  for (const pattern of [`xcodebuild .*id=${udid}`, runner]) {
    const r = pkillOf(await run('pkill', ['-f', pattern], { secs: 10 }));
    if ('why' in r) whys.push(r.why);
  }
  return whys;
}

/** A leg killed at its bound leaves its xcodebuild, a process group of its own, serving on the port. */
export async function endWda(run: Run, udid: string, wait: (ms: number) => Promise<unknown> = pause): Promise<string | undefined> {
  await killWda(run, udid);
  for (let asked = 0; asked < PORT_ASKS; asked++) {
    const r = await run('curl', ['-s', '-o', '/dev/null', '-m', '2', `http://127.0.0.1:${MEASURE_WDA_PORT}/status`], { secs: 10 });
    if (r.code === CURL_REFUSED) return undefined;
    await wait(1000);
  }
  return `port ${MEASURE_WDA_PORT} still answers, so the legs after it will be refused there`;
}

export type Made = { ok: true; udid: string; name: string } | { ok: false; why: string };

export class ScratchSims {
  private runtime: Runtime | undefined;

  constructor(
    readonly mark: string,
    private readonly wait: (ms: number) => Promise<unknown> = pause,
  ) {}

  nameOf(model: string): string {
    return `${SCRATCH_PREFIX}${model} (${this.mark})`;
  }

  /** One that fails to boot is left to `end`. */
  async make(run: Run, model: string, deviceType: string): Promise<Made> {
    if (this.runtime === undefined) {
      const r = await run('xcrun', ['simctl', 'list', 'runtimes', '-j']);
      if (failedCall(r)) return { ok: false, why: `simctl list runtimes: ${exitText(r)}` };
      this.runtime = pickRuntime((JSON.parse(r.out) as { runtimes: Runtime[] }).runtimes);
      if (this.runtime === undefined) return { ok: false, why: 'no iOS simulator runtime is installed' };
    }
    const name = this.nameOf(model);
    const made = await run('xcrun', ['simctl', 'create', name, deviceType, this.runtime.identifier]);
    const udid = made.out.trim();
    if (failedCall(made) || udid === '') return { ok: false, why: `simctl create ${model}: ${exitText(made)}` };
    for (const words of [['boot', udid], ['bootstatus', udid, '-b']]) {
      const r = await run('xcrun', ['simctl', ...words]);
      if (failedCall(r)) return { ok: false, why: `simctl ${words[0]} ${model}: ${exitText(r)}` };
    }
    await this.wait(BOOT_SETTLE_MS);
    return { ok: true, udid, name };
  }

  /** Found by the run's mark in simctl's own list, so that one whose creation was cut short is ended too. */
  async end(run: Run, only?: string): Promise<{ ended: number; whys: string[] }> {
    const mine = (await listedSims(run)).filter((d) => d.name.startsWith(SCRATCH_PREFIX) && d.name.endsWith(`(${this.mark})`) && (only === undefined || d.udid === only));
    const whys: string[] = [];
    let ended = 0;
    for (const { udid } of mine) {
      whys.push(...(await killWda(run, udid)), ...(await endCompanion({ run, udid })).whys);
      await run('xcrun', ['simctl', 'shutdown', udid]);
      const gone = await run('xcrun', ['simctl', 'delete', udid]);
      if (failedCall(gone)) whys.push(`${exitText(gone)} — by hand: xcrun simctl delete ${udid}`);
      else ended++;
    }
    return { ended, whys };
  }
}
