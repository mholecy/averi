import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import type { Recording } from './corpus.js';
import { connect, replayConfigs, type Call, type Outcome } from './differential.js';
import type { DeviceProfile } from './fake-device.js';
import { absentExpectations, EXCUSES, expectations, formExpectations, inputsIn, leakCheck, sent, sentinelled, swapped, type Excuse, type Expectation, type Replied, type SecureMark, type Verb } from './golden-spec.js';
import { HARNESS_ERROR, replyKind, type ReplyKind } from '../truth/replies.js';
import type { Side } from './side.js';
import type { CellTruth, ImeCapture } from '../truth/schema.js';
import { consistency, controlConsistency, outOfProcessKeyboard } from '../truth/truth.js';
import { hostExec, useRecognizer } from './fake-device.js';
import { ocrDecision, ocrSkip, probeHarness } from './ocr-probe.js';
import { isMain } from '../is-main.js';
import { exitCode, judgeThenPin, PINS_FILE, ratchetLines, readPins, type RatchetVerdict } from './ratchet.js';

export interface GoldenCheck {
  recording: string;
  target: string;
  verb: Verb;
  says: string;
  mismatch?: string;
  reply: string;
  kind: ReplyKind;
  calls: string[];
  read?: string;
  faults?: string[];
  skipped?: string;
}

export function faultsOf(o: { reply: string; device: readonly string[] }): string[] {
  const line = o.reply.split('\n').find((l) => HARNESS_ERROR.test(l));
  return [...(line === undefined ? [] : [line.slice(0, 200)]), ...o.device.filter((d) => d.startsWith('UNMODELLED '))];
}

export const checkOf = (recording: string, target: string, verb: Verb, says: string, mismatch: string | undefined, outcome: Outcome, read?: string): GoldenCheck => {
  const faults = faultsOf(outcome);
  return { recording, target, verb, says, ...(mismatch !== undefined && { mismatch }), reply: outcome.reply, kind: replyKind(outcome.reply), calls: sent(outcome), ...(read !== undefined && { read }), ...(faults.length > 0 && { faults }) };
};

/**
 * Decided by the harness's own probe, never by the src under test: a side whose recognizer does not compile must be
 * red, not skipped.
 */
let ocrProbe: Promise<string | undefined> | undefined;
export function ocrAvailability(): Promise<string | undefined> {
  ocrProbe ??= probeHarness(hostExec).then((o) => {
    const d = ocrDecision(ocrSkip(o), process.env);
    if (d.ask) useRecognizer('vision');
    return d.ask ? undefined : d.skip;
  });
  return ocrProbe;
}

export const skippedCheck = (recording: string, target: string, verb: Verb, says: string, why: string): GoldenCheck => ({
  recording,
  target,
  verb,
  says,
  reply: `SKIPPED — no OCR on this host: ${why}`,
  kind: 'other',
  calls: [],
  skipped: why,
});

export interface GoldenResult {
  recording: string;
  checks: GoldenCheck[];
  broken: string[];
}

export async function recordedProfile(recording: Recording, truth: CellTruth, screenshot: Buffer): Promise<DeviceProfile> {
  const beside = async (file: string | undefined) => (file === undefined || recording.source !== 'uiautomator' ? undefined : readFile(join(dirname(recording.truth!), file), 'utf8'));
  const png = PNG.sync.read(screenshot);
  const imeJson = await beside(truth.ime);
  const afterBackXml = await beside(truth.afterBack?.trees.uiautomator);
  const windowDisplays = await beside(truth.displays);
  const windowManager = await beside(truth.windows);
  return {
    platform: recording.platform,
    screen: recording.screen ?? truth.screen,
    frame: { width: png.width, height: png.height },
    screenshot,
    ...(recording.app !== undefined && { app: recording.app }),
    ...(imeJson !== undefined && { ime: JSON.parse(imeJson) as ImeCapture }),
    ...(afterBackXml !== undefined && { afterBackXml }),
    ...(windowDisplays !== undefined && { windowDisplays }),
    ...(windowManager !== undefined && { windowManager }),
  };
}

export async function goldenRecording(recording: Recording, side: Side, options: { excuses?: readonly Excuse[] } = {}): Promise<GoldenResult> {
  if (recording.truth === undefined || recording.screenshot === undefined) throw new Error(`golden: ${recording.id} names no truth or screenshot`);
  // The leak judge reads a raw tree's inputs: a normalized one would hold none, silently.
  if (recording.form !== 'raw') throw new Error(`golden: ${recording.id} is a ${recording.form} capture — golden replays raw trees only`);
  const truth = JSON.parse(await readFile(recording.truth, 'utf8')) as CellTruth;
  const screenshot = await readFile(recording.screenshot);
  const result: GoldenResult = { recording: recording.id, checks: [], broken: [] };
  const profile = await recordedProfile(recording, truth, screenshot);
  const configs = replayConfigs();
  try {
    const config = await configs.configFor(recording, undefined, truth.config);
    const c = await connect(side, recording, profile);
    const asked: Asked[] = [];
    const ask = async (e: Expectation, tag: string): Promise<void> => {
      const why = e.verb === 'ocr' ? await ocrAvailability() : undefined;
      if (why !== undefined) {
        result.checks.push(skippedCheck(recording.id, e.target ?? tag, e.verb, e.says, why));
        return;
      }
      const outcome = await c.call(e.call, config);
      result.checks.push(checkOf(recording.id, e.target ?? tag, e.verb, e.says, e.judge(outcome), outcome, e.read?.(outcome)));
      asked.push({ row: { target: e.target ?? tag, verb: e.verb, tool: e.call.tool, args: e.call.args, reply: outcome.reply }, call: e.call });
    };
    try {
      for (const t of truth.targets) {
        const why = consistency(t, recording.platform, truth.screen, truth.navigation);
        if (why !== undefined) {
          result.broken.push(`${t.tag}: ${why}`);
          continue;
        }
        for (const e of expectations(recording.platform, t, truth, recording.source, recording.payload).filter((x) => x.live === undefined)) await ask(e, t.tag);
      }
      for (const a of truth.absent ?? []) for (const e of absentExpectations(recording.platform, a, truth, recording.source, recording.payload)) await ask(e, a.tag);
      const brokenControls = (truth.form?.controls ?? []).flatMap((c) => {
        const why = controlConsistency(c, outOfProcessKeyboard(recording.platform, truth.form?.keyboard?.frame, truth.form?.keyboard?.panels));
        return why === undefined ? [] : [`${c.tag}: ${why}`];
      });
      result.broken.push(...brokenControls);
      if (brokenControls.length === 0) {
        for (const e of formExpectations(recording.platform, truth, recording.source, recording.payload).filter((x) => x.live === undefined)) await ask(e, e.target);
      }
    } finally {
      await c.close();
    }
    const excuses = options.excuses ?? EXCUSES;
    const trees = [recording.payload, ...(profile.afterBackXml === undefined ? [] : [profile.afterBackXml])];
    const inputs = trees.flatMap((t) => inputsIn(t, recording.source));
    if (asked.length > 0 && inputs.some((i) => i.value !== undefined)) result.checks.push(leakCheck(recording.id, 'values', asked.map((a) => a.row), inputs, excuses));
    if (asked.length > 0 && inputs.length > 0) result.checks.push(await sentinelReplay({ recording, side, profile, config }, asked, excuses, 'bullets'));
    if (asked.length > 0 && inputs.some((i) => i.secure)) result.checks.push(await sentinelReplay({ recording, side, profile, config }, asked, excuses, 'none'));
  } finally {
    await configs.remove();
  }
  return result;
}

interface Asked {
  readonly row: Replied;
  readonly call: Call;
}

interface Served {
  readonly recording: Recording;
  readonly side: Side;
  readonly profile: DeviceProfile;
  readonly config: string;
}

async function sentinelReplay({ recording, side, profile, config }: Served, asked: readonly Asked[], excuses: readonly Excuse[], secureMark: SecureMark): Promise<GoldenCheck> {
  const shown = sentinelled(recording.payload, recording.source, new Map(), secureMark);
  const back = profile.afterBackXml === undefined ? undefined : sentinelled(profile.afterBackXml, recording.source, shown.sentinels, secureMark);
  const swaps = [...shown.swaps, ...(back?.swaps.filter(([v]) => !shown.swaps.some(([w]) => w === v)) ?? [])];
  const c = await connect(side, { ...recording, payload: shown.payload }, { ...profile, ...(back !== undefined && { afterBackXml: back.payload }) });
  const replied: Replied[] = [];
  const faults: string[] = [];
  try {
    for (const { row, call } of asked) {
      const outcome = await c.call({ ...call, args: swapped(call.args, swaps) }, config);
      replied.push({ ...row, args: swapped(row.args, swaps), reply: outcome.reply });
      faults.push(...faultsOf(outcome).map((f) => `${row.target} ${row.verb}: ${f}`));
    }
  } finally {
    await c.close();
  }
  const secure = new Set([shown, ...(back === undefined ? [] : [back])].flatMap((t) => inputsIn(t.payload, recording.source)).filter((i) => i.secure).map((i) => i.key));
  const sentinels = [...(back ?? shown).sentinels].map(([key, value]) => ({ key, value, secure: secure.has(key) }));
  const check = leakCheck(recording.id, secureMark === 'bullets' ? 'sentinels' : 'bare sentinels', replied, sentinels, excuses);
  return faults.length === 0 ? check : { ...check, faults };
}

export function censusReport(results: readonly GoldenResult[]): string {
  const leaks = results.flatMap((r) => r.checks.filter((c) => c.verb === 'leak'));
  const red = leaks.filter((c) => c.mismatch !== undefined);
  const lines = [`# Leak census, no excuse: ${leaks.length} leak checks, ${red.length} quoting`];
  for (const c of leaks) lines.push('', `## ${c.recording} ${c.target} leak — ${c.mismatch ?? 'ok'}`, ...c.reply.split('\n'), ...(c.faults ?? []).map((f) => `FAULT ${f}`));
  return lines.join('\n');
}

export function goldenReport(results: readonly GoldenResult[], verdict?: RatchetVerdict): string {
  const checks = results.flatMap((r) => r.checks);
  const bad = checks.filter((c) => c.mismatch !== undefined);
  const faulted = checks.filter((c) => c.faults !== undefined);
  const skipped = checks.filter((c) => c.skipped !== undefined);
  const lines = [
    `# Golden: ${checks.length} checks, ${bad.length} mismatches${verdict === undefined ? '' : ` (${verdict.standing} known, ${verdict.unknown.length} new)`}, ${results.reduce((a, r) => a + r.broken.length, 0)} broken targets${faulted.length > 0 ? `, ${faulted.length} with a harness fault` : ''}${skipped.length > 0 ? `, ${skipped.length} skipped (no OCR on this host: ${skipped[0].skipped})` : ''}`,
    '',
    ...(verdict === undefined ? [] : ratchetLines(verdict)),
  ];
  for (const r of results) {
    lines.push(`## ${r.recording}`);
    for (const b of r.broken) lines.push(`- BROKEN ${b}`);
    for (const c of r.checks) {
      lines.push(c.skipped !== undefined ? `- skipped ${c.target} ${c.verb}: ${c.says}` : c.mismatch === undefined ? `- ok ${c.target} ${c.verb}: ${c.says}` : `- MISMATCH ${c.target} ${c.verb}: expected ${c.says} — ${c.mismatch}`);
      for (const f of c.faults ?? []) lines.push(`  - FAULT ${f}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export const cellOf = (r: Pick<Recording, 'file'>) => r.file.slice(0, r.file.indexOf('.') < 0 ? undefined : r.file.indexOf('.'));
const stemOf = (r: Pick<Recording, 'file'>) => r.file.replace(/\.(json|xml)$/, '');

export const parseOnly = (value: string | undefined): string[] | undefined =>
  value === undefined ? undefined : value.split(',').map((t) => t.trim()).filter((t) => t !== '');

/** A token that names no capture is an error, and so is a selection of none: a replay of nothing would read as all green. */
export function selectRecordings<R extends Pick<Recording, 'run' | 'file'>>(recordings: readonly R[], only: readonly string[] | undefined): R[] {
  if (recordings.length === 0) throw new Error('golden: the corpus holds no capture with a truth');
  if (only === undefined) return [...recordings];
  if (only.length === 0) throw new Error('golden --only: no capture named');
  const matches = (r: R, token: string) => {
    const slash = token.lastIndexOf('/');
    if (slash >= 0 && token.slice(0, slash) !== r.run) return false;
    const name = token.slice(slash + 1);
    return name === cellOf(r) || name === stemOf(r) || name === r.file;
  };
  const none = only.filter((t) => !recordings.some((r) => matches(r, t)));
  if (none.length > 0) throw new Error(`golden --only: ${none.join(', ')} names no capture of the corpus`);
  return recordings.filter((r) => only.some((t) => matches(r, t)));
}

export interface GoldenJson {
  side: string;
  results: GoldenResult[];
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      corpus: { type: 'string' },
      side: { type: 'string' },
      worktrees: { type: 'string' },
      only: { type: 'string' },
      json: { type: 'boolean' },
      against: { type: 'string' },
      census: { type: 'boolean' },
      pin: { type: 'string' },
    },
  });
  const census = values.census === true;
  if (values.corpus === undefined || [values.json === true, values.against !== undefined, census].filter(Boolean).length > 1 || (census && values.pin !== undefined)) {
    throw new Error('usage: golden.ts --corpus <dir> [--side <ref|path>] [--worktrees <dir>] [--only <cell>[,<cell>…]] [--json | --against <base.json> | --census] [--pin <pins.json>]');
  }
  if (values.pin !== undefined && values.side !== undefined) throw new Error("golden --pin: the pins are this checkout's replies — not with --side");
  const against = values.against;
  const base = against === undefined ? undefined : { against, results: (await import('./golden-diff.js')).baseOf(await readFile(resolve(against), 'utf8'), against) };
  // git runs, and the cleanup's execFileSync is bound, before the fake device refuses every process.
  const { codeRoot } = await import('./checkout.js');
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const code = codeRoot(repo, values.side ?? repo, 'golden', resolve(values.worktrees ?? tmpdir()));
  const cleanup = code.cleanup === undefined ? undefined : (await import('node:child_process')).execFileSync.bind(null, 'git', ['-C', repo, 'worktree', 'remove', '--force', code.root], { stdio: 'ignore' });
  const { installFakeDevice } = await import('./fake-device.js');
  const { installVirtualClock } = await import('./clock.js');
  installFakeDevice();
  installVirtualClock();
  const { loadSide } = await import('./side.js');
  const { loadCorpus, failedCaptureLines } = await import('./corpus.js');
  try {
    const side = await loadSide(code.root);
    for (const line of await failedCaptureLines(resolve(values.corpus))) console.error(line);
    const corpus = selectRecordings((await loadCorpus(resolve(values.corpus))).filter((r) => r.truth !== undefined), parseOnly(values.only));
    const results: GoldenResult[] = [];
    for (const r of corpus) results.push(await goldenRecording(r, side, census ? { excuses: [] } : {}));
    if (census) console.log(censusReport(results));
    else {
      const { KNOWN, KNOWN_FILES } = await import('../../tests/differential/golden/files.js');
      const committed = await readPins(PINS_FILE);
      const pinFile = values.pin === undefined ? undefined : resolve(values.pin);
      const { verdict, written } = await judgeThenPin(results, KNOWN, committed, pinFile);
      if (written !== undefined) console.error(`golden --pin: ${Object.keys(written).length} pins written to ${pinFile}`);
      if (base !== undefined) {
        const { diffReport, goldenDiff } = await import('./golden-diff.js');
        console.log(diffReport(base.against, goldenDiff(base.results, results, KNOWN_FILES, KNOWN, committed)));
      } else console.log(values.json === true ? JSON.stringify({ side: side.root, results } satisfies GoldenJson) : goldenReport(results, verdict));
      // Without the re-pins under `--against`: the diff's own Re-pin section shows them.
      if (base !== undefined || values.json === true) for (const l of ratchetLines(verdict, { repin: base === undefined })) console.error(l);
      process.exitCode = exitCode(verdict);
    }
  } finally {
    cleanup?.();
  }
}
