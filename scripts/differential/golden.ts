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
import { replyKind, type ReplyKind } from '../truth/replies.js';
import type { Side } from './side.js';
import { pct, type CellTruth, type ImeCapture } from '../truth/schema.js';
import { consistency, controlConsistency, outOfProcessKeyboard } from '../truth/truth.js';
import { hostExec, useRecognizer } from './fake-device.js';
import { ocrDecision, ocrSkip, probeHarness } from './ocr-probe.js';
import { isMain } from '../is-main.js';
import { exitCode, judgeThenPin, PINS_FILE, ratchetLines, readPins, type RatchetVerdict } from './ratchet.js';

/**
 * The golden mode (docs/plans/2026-10-15-ground-truth-lab-app.md): ground-truth captures (scripts/truth/capture.ts)
 * replayed through ONE side, the fake device serving the screenshot the device showed, and each verb's answer judged
 * against what the truth implies (golden-spec.ts) — not against another checkout. A mismatch is a bug found without a
 * device round; a target whose truth's sources disagree is a broken cell, reported and not judged. Each capture's
 * replies are judged once more, by the leak judge (golden-spec/leak.ts, ADR 0043's A54 rule): its checks are keyed
 * `<capture> values leak`, `<capture> sentinels leak` and `<capture> bare sentinels leak` (goldenRecording) and
 * ratcheted as any other.
 *
 *   node --import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth [--side <git ref | path>]
 *     [--worktrees <dir>] [--only <cell>[,<cell>…]] [--json | --against <base.json> | --census] [--pin <pins.json>]
 *
 * The side defaults to this checkout; an older commit's src is loaded by this checkout's harness (side.ts). `--only`
 * keeps the captures a token names (selectRecordings); `--json` prints the results as data (GoldenJson) in place of the
 * report; `--against` a `--json` file of an earlier run prints, in place of the report, what changed since
 * (golden-diff.ts: changed checks, the KNOWN rows to strike, the COUNTS to write, the known rows to re-pin); `--pin`
 * writes the known mismatches' replies to a pins file (ratchet.ts#repinned: the pin of a row skipped here, or of a
 * capture not replayed, held), beside any of them. A check whose reply is a harness or JavaScript error, or whose call
 * sent a command the fake device does not model, carries it as `faults` (faultsOf), in the JSON and the report.
 * `--census` replays with the leak judge given no excuse and prints, in place of the report, every leak check with its
 * full reply (censusReport): every quote of an input's text the replies hold, each said by its length — what the
 * excuses (golden-spec/leak.ts#EXCUSES) were read from; it judges nothing and exits 0.
 *
 * The exit code is the ratchet's (ratchet.ts, as golden.test.ts holds it): this checkout's KNOWN and its COMMITTED pins
 * (tests/differential/golden/pins.json), over the captures replayed — judged before `--pin` writes anything
 * (ratchet.ts#judgeThenPin), so a run that rewords a reply exits 1 even as it re-pins; the next, the pins committed, 0.
 * 1 on a mismatch KNOWN does not list, a known one drifted from its class, reply kind, calls or pin, a fault, or a
 * broken target; 0 with every mismatch a standing known one — the report heads them `N known, 0 new`. Its findings go
 * to the report, and to stderr under `--json` and `--against` (there without the re-pins, which the diff shows).
 * `--pin` refuses `--side`: the pins are this checkout's replies.
 */

export interface GoldenCheck {
  recording: string;
  target: string;
  verb: Verb;
  says: string;
  /** undefined: as the truth implies. */
  mismatch?: string;
  reply: string;
  /** What kind of reply it is (scripts/truth/replies.ts#replyKind): the ratchet pins it for a known mismatch. */
  kind: ReplyKind;
  /**
   * The taps and swipes the device was sent (golden-spec/judges.ts#sent): the ratchet pins them for a known mismatch.
   */
  calls: string[];
  /** What the row read of the reply where its first line says nothing of it (Expectation.read): absent elsewhere. */
  read?: string;
  /** What says the HARNESS failed, not the tool (`faultsOf`): absent when none. */
  faults?: string[];
  /**
   * Why the row was not asked: an `ocr` row on a host whose recognizer cannot read (ocrAvailability) — no verdict either
   * way, never a mismatch; its reply says so. Absent on every row asked.
   */
  skipped?: string;
}

/**
 * A reply that is a JavaScript error or the harness's own, not a tool's answer — the harness's errors, so read here, not
 * by scripts/truth/replies.ts (which reads averi's replies): thrown through the MCP client
 * (`THROW`), a TypeError/ReferenceError of a side loaded wrong ("this.factory is not a function"), or the fake device's
 * refusal (`differential: …`).
 */
export const HARNESS_ERROR = /^THROW |\bis not a (?:function|constructor)\b|\bCannot read properties of\b|\bis not defined\b|\bdifferential: /;

/**
 * Why a call's outcome is no evidence about the side's tool: its reply a harness error (HARNESS_ERROR), and each
 * device command the fake does not model (`UNMODELLED …`) — the tool asked something no recording answers.
 */
export function faultsOf(o: { reply: string; device: readonly string[] }): string[] {
  const line = o.reply.split('\n').find((l) => HARNESS_ERROR.test(l));
  return [...(line === undefined ? [] : [line.slice(0, 200)]), ...o.device.filter((d) => d.startsWith('UNMODELLED '))];
}

/** One golden row: the call's verdict, its reply, kind and device calls, and its faults (faultsOf) when it has any. */
export const checkOf = (recording: string, target: string, verb: Verb, says: string, mismatch: string | undefined, outcome: Outcome, read?: string): GoldenCheck => {
  const faults = faultsOf(outcome);
  return { recording, target, verb, says, ...(mismatch !== undefined && { mismatch }), reply: outcome.reply, kind: replyKind(outcome.reply), calls: sent(outcome), ...(read !== undefined && { read }), ...(faults.length > 0 && { faults }) };
};

/**
 * Whether the `ocr` rows can be judged here, once per process: undefined to ask them — the fake device then runs the
 * host's recognizer for every side (useRecognizer('vision')) — else why not. Decided by the harness's own probe
 * (ocr-probe.ts#ocrSkip, never the src under test): skipped only when the host is not macOS, has no `swiftc`, or Vision
 * answers `nilError` (a sandbox); any other failure asks the rows, so a side whose recognizer does not compile or reads
 * wrong is red, not skipped. `GOLDEN_OCR=require` makes a skip an error: the ratchet then cannot pass without them.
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

/** An `ocr` row not asked (ocrAvailability): no call made, no mismatch, the reason in its reply. */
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
  /** Targets and controls whose truth's sources disagree (scripts/truth/truth.ts#consistency, #controlConsistency). */
  broken: string[];
}

/**
 * The device a ground-truth capture was taken on, as the fake serves it: its screenshot, and on Android (uiautomator)
 * what the device itself answered beside its tree, each file beside the truth — the IME's answers when captured with it
 * up (the fake then starts each call with the keyboard shown), the dump of the screen after one back hid it
 * (CellTruth.afterBack), its system bands with the IME down (CellTruth.displays: the navigation mode's own bar) and the
 * window manager's word on the focused window (CellTruth.windows).
 */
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

/**
 * One capture through golden: each row asked and judged, then the leak judge over its replies (golden-spec/leak.ts,
 * ADR 0043's A54 rule) — `<capture> values leak` over the inputs' recorded texts where the tree holds one, and, where it
 * holds any input, `<capture> sentinels leak`: every row asked again over the tree with each input's text a sentinel
 * (sentinelReplay); where it holds a secure input, `<capture> bare sentinels leak` too, its secure sentinels with no
 * bullet in front (ADR 0043's A189 amendment: a secure reading with no bullet is printed masked). `excuses`: what lets
 * a run of a text through (leak.ts#EXCUSES; none for a raw census).
 */
export async function goldenRecording(recording: Recording, side: Side, options: { excuses?: readonly Excuse[] } = {}): Promise<GoldenResult> {
  if (recording.truth === undefined || recording.screenshot === undefined) throw new Error(`golden: ${recording.id} names no truth or screenshot`);
  // The leak judge reads a RAW tree's inputs (golden-spec/leak.ts#inputsIn): a normalized one would hold none, silently.
  if (recording.form !== 'raw') throw new Error(`golden: ${recording.id} is a ${recording.form} capture — golden replays raw trees only`);
  const truth = JSON.parse(await readFile(recording.truth, 'utf8')) as CellTruth;
  const screenshot = await readFile(recording.screenshot);
  const result: GoldenResult = { recording: recording.id, checks: [], broken: [] };
  const profile = await recordedProfile(recording, truth, screenshot);
  // The replay's averi.yaml, removed when the replay ends, however it ends (a refused connection, a throwing close).
  const configs = replayConfigs();
  try {
    const config = await configs.configFor(recording, undefined, truth.config);
    const c = await connect(side, recording, profile);
    // The rows asked, each its reply and the call that drew it: the leak judge's input, and the rows the sentinel
    // replay asks again.
    const asked: Asked[] = [];
    // One row asked and judged, keyed by its target (`tag` unless the row names its own, Expectation.target): an `ocr`
    // row on a host whose recognizer cannot read is skipped, not asked (ocrAvailability).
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
        // A live-only row (its truth a dynamic: golden-spec/judges.ts#Expectation.live) is the live golden's, never
        // asked here.
        for (const e of expectations(recording.platform, t, truth, recording.source, recording.payload).filter((x) => x.live === undefined)) await ask(e, t.tag);
      }
      // A target laid out nowhere (CellTruth.absent, T6): no frame to be inconsistent with — its rows are asked toward
      // where it lies (golden-spec/edges.ts#absentRows), after the framed targets'.
      for (const a of truth.absent ?? []) for (const e of absentExpectations(recording.platform, a, truth, recording.source, recording.payload)) await ask(e, a.tag);
      // A form cell: its rows are judged unless a control's probe disagrees with its frame — then the cell is broken.
      const brokenControls = (truth.form?.controls ?? []).flatMap((c) => {
        const why = controlConsistency(c, outOfProcessKeyboard(recording.platform, truth.form?.keyboard?.frame, truth.form?.keyboard?.panels));
        return why === undefined ? [] : [`${c.tag}: ${why}`];
      });
      result.broken.push(...brokenControls);
      if (brokenControls.length === 0) {
        // A live-only form row (Expectation.live) is the live golden's, never asked here — as a target's.
        for (const e of formExpectations(recording.platform, truth, recording.source, recording.payload).filter((x) => x.live === undefined)) await ask(e, e.target);
      }
    } finally {
      await c.close();
    }
    const excuses = options.excuses ?? EXCUSES;
    // A capture no row asked (views-autocomplete) has no reply to judge: no leak check either.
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

/** A row asked in a capture's replay: its reply as the leak judge reads it, and the call that drew it. */
interface Asked {
  readonly row: Replied;
  readonly call: Call;
}

/** The capture a replay serves, and where: what the sentinel replay serves again with its tree changed. */
interface Served {
  readonly recording: Recording;
  readonly side: Side;
  readonly profile: DeviceProfile;
  readonly config: string;
}

/**
 * The sentinel replay (golden-spec/leak.ts#sentinelled): the capture's tree — and an Android capture's after-back dump,
 * one sentinel per field across both — with every input's text a sentinel of its own, and every row asked in the
 * capture's replay asked again, each argument that is a recorded text the same sentinel (leak.ts#swapped: an expected
 * text that is the value, or a selector condition whose whole value it is, names the sentinel, so the call reaches what
 * it reached). The fake device serves the same screenshot: an `ocr` row reads the recorded pixels. Only the leak judge
 * reads these replies — the rows' own judges asked the recorded tree — as `<capture> sentinels leak`, or, its secure
 * sentinels bare and padded (`secureMark` `none`, leak.ts#sentinelled), as `<capture> bare sentinels leak`; a
 * reply with a harness fault is that check's fault.
 */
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
  // Secure where either tree marks the field so (Input.secure): its sentinel carries the bullets in front, or none
  // under `secureMark` `none`.
  const secure = new Set([shown, ...(back === undefined ? [] : [back])].flatMap((t) => inputsIn(t.payload, recording.source)).filter((i) => i.secure).map((i) => i.key));
  const sentinels = [...(back ?? shown).sentinels].map(([key, value]) => ({ key, value, secure: secure.has(key) }));
  const check = leakCheck(recording.id, secureMark === 'bullets' ? 'sentinels' : 'bare sentinels', replied, sentinels, excuses);
  return faults.length === 0 ? check : { ...check, faults };
}

/**
 * The census (`--census`): each capture's leak checks, run with no excuse, each headed `## <capture> <target> leak` and
 * its verdict, then its reply — every quote line, the text said by its length; the capture with none, nothing.
 */
export function censusReport(results: readonly GoldenResult[]): string {
  const leaks = results.flatMap((r) => r.checks.filter((c) => c.verb === 'leak'));
  const red = leaks.filter((c) => c.mismatch !== undefined);
  const lines = [`# Leak census, no excuse: ${leaks.length} leak checks, ${red.length} quoting`];
  for (const c of leaks) lines.push('', `## ${c.recording} ${c.target} leak — ${c.mismatch ?? 'ok'}`, ...c.reply.split('\n'), ...(c.faults ?? []).map((f) => `FAULT ${f}`));
  return lines.join('\n');
}

/**
 * The report: per capture, each target's verbs `ok` or `MISMATCH`, and the broken targets — headed, given the ratchet's
 * verdict, by how many mismatches are known and new, then what the ratchet has to say (ratchet.ts#ratchetLines).
 */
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

export { pct };

/** A capture's cell: its file name up to the first dot (`form-keyboard.wda.json` → `form-keyboard`). */
export const cellOf = (r: Pick<Recording, 'file'>) => r.file.slice(0, r.file.indexOf('.') < 0 ? undefined : r.file.indexOf('.'));
/**
 * A capture's file name without its extension (`form-keyboard.wda.json` → `form-keyboard.wda`, `alert-dim.xml` →
 * `alert-dim`).
 */
const stemOf = (r: Pick<Recording, 'file'>) => r.file.replace(/\.(json|xml)$/, '');

export const parseOnly = (value: string | undefined): string[] | undefined =>
  value === undefined ? undefined : value.split(',').map((t) => t.trim()).filter((t) => t !== '');

/**
 * The captures `only` names, in corpus order (all of them when `only` is undefined). A token is a cell
 * (`form-keyboard`: every source of it), a capture without its extension (`form-keyboard.wda`) or its file name
 * (`form-keyboard.wda.json`), each optionally behind its run (`ios-iphone17-ios27/alert-dim`). Strict: a token that
 * names no capture is an error naming it — a filter that silently matches nothing would read as all green.
 */
export function selectRecordings<R extends Pick<Recording, 'run' | 'file'>>(recordings: readonly R[], only: readonly string[] | undefined): R[] {
  if (only === undefined) return [...recordings];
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

// --- the command line ---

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
  // The pins are this checkout's replies (the ratchet compares this checkout's runs with them): another side's are not.
  if (values.pin !== undefined && values.side !== undefined) throw new Error("golden --pin: the pins are this checkout's replies — not with --side");
  // The base is read first: a missing file, or one no `--json` run wrote, fails before any replay.
  const against = values.against;
  const base = against === undefined ? undefined : { against, results: (await import('./golden-diff.js')).baseOf(await readFile(resolve(against), 'utf8'), against) };
  // The checkout first: git runs before the fake device refuses every process.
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
    // The census judges nothing: no ratchet, exit 0.
    if (census) console.log(censusReport(results));
    else {
      // The ratchet's files are this checkout's: KNOWN, the rows to strike and the counts to write are in them.
      const { KNOWN, KNOWN_FILES } = await import('../../tests/differential/golden/files.js');
      // Judged against the committed pins, before `--pin` writes (judgeThenPin): `--pin` only writes.
      const committed = await readPins(PINS_FILE);
      const pinFile = values.pin === undefined ? undefined : resolve(values.pin);
      const { verdict, written } = await judgeThenPin(results, KNOWN, committed, pinFile);
      if (written !== undefined) console.error(`golden --pin: ${Object.keys(written).length} pins written to ${pinFile}`);
      if (base !== undefined) {
        const { diffReport, goldenDiff } = await import('./golden-diff.js');
        console.log(diffReport(base.against, goldenDiff(base.results, results, KNOWN_FILES, KNOWN, committed)));
      } else console.log(values.json === true ? JSON.stringify({ side: side.root, results } satisfies GoldenJson) : goldenReport(results, verdict));
      // The report carries the ratchet's findings; the JSON and the diff do not, so they go to stderr — but the re-pins,
      // which the diff's own Re-pin section already shows.
      if (base !== undefined || values.json === true) for (const l of ratchetLines(verdict, { repin: base === undefined })) console.error(l);
      process.exitCode = exitCode(verdict);
    }
  } finally {
    cleanup?.();
  }
}
