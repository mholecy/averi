import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DeviceAdapter, Platform } from '../adapters/types.js';
import type { AveriConfig } from '../flow/config.js';
import type { EnvValues } from '../flow/credentials.js';
import { preflight } from './preflight.js';
import { formatTrace, FlowEngine, runRequestOf, type EngineContext, type TraceEntry } from '../flow/engine.js';
import { Verifier, type AssertResult, type AssertSpec } from '../verify/assert.js';
import { appHealth } from './app-health.js';
import { finalFrame, legText, type FinalFrame } from './run-reply.js';
import { ReadHandOff } from '../ui-tree/read-handoff.js';
import { errorMessage } from '../util/error-message.js';
import { readFailure } from '../util/read-failure.js';
import type { MeasuredFrame, TreeFrame } from '../verify/capture.js';
import {
  compareColorParity,
  contractHasColorAnchors,
  formatColorParity,
  validateColorContract,
  type ColorParityOptions,
} from '../verify/color-parity.js';
import { checkLayoutContract, parseLayoutContract, type LayoutContract } from '../verify/layout-contract.js';
import { ocrEngineFor, type OcrEngine } from '../verify/ocr.js';
import {
  compareRectParity,
  formatRectParity,
  validateRectContract,
  type RectLeg,
} from '../verify/rect-parity.js';
import {
  compareTextParity,
  contractHasTextAnchors,
  formatTextParity,
  textMeasurement,
  validateTextContract,
} from '../verify/text-parity.js';
import type { Contribution } from '../verify/contribution.js';
import { countOf } from '../util/count.js';
import { claimed } from './claims.js';

/**
 * The `verify` tool's orchestration: run the same sequence on each requested
 * platform, then compare the legs.
 *
 * It lives in its own layer above flow/ and verify/ because it COMPOSES both —
 * a FlowEngine to get the app where it needs to be, a Verifier to check it —
 * and neither engine may depend on the other.
 */

interface VerificationRequestBase extends EngineContext {
  /** Already normalized: deduped, canonical android-then-ios order. */
  platforms: Platform[];
  cfg: AveriConfig;
  /** The environment the legs' engines resolve `${VAR}` from — the loader's, beside `cfg`. */
  env: EnvValues;
  specs: AssertSpec[];
  state?: string;
  flow?: string;
  baselineDir: string;
  /**
   * Test seam: the OCR recognizer behind every OCR read the run makes itself
   * — the text-parity table AND each leg's `ocr` asserts. A flow's `assert:`
   * steps build their own Verifier in the engine and are outside this choice.
   */
  ocrEngine?: OcrEngine;
}

/**
 * The layout contract, one of two ways — never both, and the types say so
 * rather than a documented precedence:
 *
 * - `contractPath`: the file the user named. The run reads, parses and
 *   validates it itself, all before any adapter is resolved: a typo'd path, a
 *   malformed file and a bad field value are the same class of mistake and
 *   must not cost a device run. The path is also what a refusal quotes — a
 *   message that names the file is the one its author can act on.
 * - `contract`: one already in memory (the run-level tests; a caller that
 *   built it). Held to the same schema (layout-contract.ts#checkLayoutContract)
 *   and validated the same way; a refusal cannot name a file.
 */
type ContractInput =
  | { contractPath?: string; contract?: never }
  | { contract?: LayoutContract; contractPath?: never };

export type VerificationRequest = VerificationRequestBase & ContractInput;

export interface VerificationOutput {
  /** Markdown sections, in order; the caller joins them with a blank line. */
  sections: string[];
  /** One PNG per leg that got far enough to produce one, in platform order. */
  screenshots: Buffer[];
}

/**
 * What one platform's leg produced. `final.frame` is the settled frame the leg
 * ended on — the png returned to the caller and, with a contract, the tree
 * and the one scale the parity tables measure against; absent parts carry
 * their reason (verify/capture.ts). Absent altogether, with `final.failed`, when
 * the capture itself threw (run/run-reply.ts#finalFrame).
 */
type VerificationLeg = {
  trace: TraceEntry[];
  results: AssertResult[];
  health: string;
  final: FinalFrame;
};

/**
 * Every parity dimension opens the same way — no tree, no contribution — and
 * all three said so in the same words. One owner, because the words are the
 * point: a dimension that dropped a leg SILENTLY would print a one-platform
 * table that looks like a completed comparison.
 */
const noTreeNote = (p: Platform, reason: string): string =>
  `(${p}: UI tree read failed — ${reason} — compared without it)`;

/**
 * The leg's frame when it carries a tree — where every table starts, and the
 * ONE place the no-tree note is decided (`measuredOf` below adds the one
 * further note a tree-bearing frame can carry: the png did not decode). A
 * leg is only asked for a frame with a tree when there is a contract, and
 * the tables only exist then; the fallback wording covers the shape the
 * types cannot rule out.
 */
const withTree = (leg: VerificationLeg, p: Platform): Contribution<TreeFrame> => {
  const { frame, failed } = leg.final;
  if (frame === undefined) return { note: `(${p}: no screenshot — ${failed} — compared without it)` };
  const m = frame.measured;
  // The frame is spread, not re-spelled, so what it says about itself
  // (`stability`, `captures`, whatever comes next) reaches every table.
  if (m?.tree !== undefined) return { value: { ...frame, measured: m } };
  return { note: noTreeNote(p, m?.error ?? 'no UI tree was read for this leg') };
};

/**
 * What the rect table reads off a leg: the tree and the window width judged
 * for it at capture (verify/scale.ts#windowWidth) — both tree-bearing arms
 * carry them, so a png that did not decode costs this table nothing.
 */
const rectLegOf = (leg: VerificationLeg, p: Platform): Contribution<RectLeg> => {
  const got = withTree(leg, p);
  if ('note' in got) return got;
  const { tree, window } = got.value.measured;
  return { value: { tree, window } };
};

/**
 * The frame's measured half, or why there is none — the frame's own one
 * sentence, which names the tree read when that is what failed and the png
 * decode when the tree is here and the pixels are not.
 */
const measuredOf = (leg: VerificationLeg, p: Platform): Contribution<MeasuredFrame> => {
  const got = withTree(leg, p);
  if ('note' in got) return got;
  const m = got.value.measured;
  return m.error === undefined ? { value: m } : { note: `(${p}: ${m.error} — compared without it)` };
};

/**
 * The parity dimensions a contract can add to a run: the table's title, the
 * predicate deciding whether THIS contract produces it, and the comparator's
 * own validator for the fields it will read.
 *
 * One owner for "is this table produced", on purpose: the same `produced` is
 * asked twice per run — before the legs, to decide whose fields are validated,
 * and after them, to decide which sections are appended. Two copies of the
 * predicate could drift into the one bug this must not have: refusing a run
 * over a field no table would ever have read (the geometry-only caller of
 * layout-contract.ts's header), or running one whose table can only fail.
 *
 * One owner for the OPTIONS for the same reason: the validator answers "what
 * would the comparator raise" only if both are asked under the same options —
 * the colour theme picks the contract key that is read. `COLOR_OPTIONS` is the
 * ONE object handed to both the colour `validate` (dimensionProblems) and the
 * compare call below; a dark-mode round that set the theme for the comparator
 * alone would let a bad `bg_dark` through validation and fail it after the
 * legs, which is the cost this whole check exists to remove. Colour is the
 * only dimension with options: the rect and text comparators, and their
 * validators, read everything from the contract.
 *
 * The table holds FACTS only — title, produced, validate — the three
 * that are asked at two moments (before the legs, after them) and must agree
 * between the two. Everything about HOW one table is built — what a leg
 * contributes, what the section says when no leg could, what the run decided
 * before any leg — is handed to `paritySection` at the one call that builds
 * it: those hooks have one or two users each, so they fail the deletion test
 * as fields of this record. Comparing and formatting stay hand-written per
 * dimension below, on purpose: the three degrade differently, and the
 * 2026-08-14 review's decision stands — no generic reporting framework.
 * Rejected: its opposite, a `report()` in the record and one loop over the
 * three, which would need type erasure to iterate a heterogeneous record.
 */
interface ParityDimension {
  title: string;
  produced: (contract: LayoutContract) => boolean;
  validate: (contract: LayoutContract) => string[];
}

/**
 * The colour table's options — validated under and compared under, both
 * through this one object (see ParityDimension).
 *
 * Theme is always 'light' — deliberate: verify exposes no theme input
 * because averi cannot switch device themes, and sampling a light capture
 * against bg_dark hexes would fake dark evidence. The comparator's theme
 * option (and its tests) is the plumbing for the deferred dark-mode round.
 */
const COLOR_OPTIONS: ColorParityOptions = { theme: 'light' };

const DIMENSIONS: { rect: ParityDimension; color: ParityDimension; text: ParityDimension } = {
  // Geometry is what a contract IS: the rect table exists whenever one does.
  rect: {
    title: 'rect parity',
    produced: () => true,
    validate: validateRectContract,
  },
  // Opt-in: any anchor carrying bg / bg_dark / sample. Reuses each leg's
  // frame — the exact pixels already returned to the caller, the tree read
  // beside them and the scale derived once — never a second capture that
  // could race a UI change. Under COLOR_OPTIONS, the one theme verify runs.
  color: {
    title: 'color parity',
    produced: contractHasColorAnchors,
    validate: (contract) => validateColorContract(contract, COLOR_OPTIONS),
  },
  // Opt-in: any anchor carrying text / text_dynamic. The recognizer runs on
  // the bytes each leg already returned; when it cannot run at all the run
  // says so once and every leg stands on its tree (text-parity.ts#textMeasurement).
  text: {
    title: 'text parity',
    produced: contractHasTextAnchors,
    validate: validateTextContract,
  },
};

/** The one sentence two tables share for "no leg had a tree" — rect and text both stand on the tree alone. */
const SKIPPED_NO_TREE = 'SKIPPED: no leg produced a UI tree.';

const dimensionProblems = (d: ParityDimension, contract: LayoutContract): string[] =>
  d.produced(contract) ? d.validate(contract) : [];

/**
 * Every problem the run's own tables would raise about the contract's field
 * values, one line each, named by dimension — empty when there is none.
 *
 * Why it exists: the schema leaves bg / bg_dark / sample / text / text_dynamic
 * and three tolerances `unknown` so the comparator that knows a field words
 * its diagnosis. Without this, that diagnosis is only reachable at READ time
 * — after both legs — so `bg: "#white"` or `tolerance_de: "6"` would cost
 * minutes of device work to surface as a `FAILED:` section. The contract is
 * in hand before any leg starts; so is the answer.
 *
 * A dimension is asked only if this contract would produce its table, so a
 * contract with no colour anchors is never refused over `tolerance_de`.
 *
 * Each validator asks what its comparator will ask — the contract, and for
 * colour the same COLOR_OPTIONS the table below hands the comparator — so
 * what is refused here is what would have failed there.
 *
 * The lines are the comparators' messages UNTOUCHED: each already opens with
 * its dimension's title, which is what names the dimension per line (pinned
 * in tests/run/verify.test.ts). Nothing is prefixed here, so a refusal line
 * and the read-time `FAILED:` text for the same field cannot differ.
 *
 * Rejected alternatives: typing the fields in the schema (a generic zod
 * message, and it rejects for callers that never read the field — see the
 * layout-contract.ts header); validating in the MCP handler (orchestration
 * owns "before the legs", and the handler stays a delegation); and dropping
 * the read-time checks now that this runs first (they remain the comparators'
 * own guard for every caller that is not this run, and paritySection's
 * containment stays).
 */
export function contractProblems(contract: LayoutContract): string[] {
  return [
    ...dimensionProblems(DIMENSIONS.rect, contract),
    ...dimensionProblems(DIMENSIONS.color, contract),
    ...dimensionProblems(DIMENSIONS.text, contract),
  ];
}

/**
 * The refusal for an invalid contract: ALL problems in one message, so the
 * contract is fixed in one edit rather than one device run per typo, and the
 * one thing the caller most needs to know about what it cost — nothing. It
 * names the file when the caller said which one, as parseLayoutContract's
 * errors do: "the layout contract" is no help to someone holding several.
 */
const contractRefusal = (problems: string[], source?: string): string =>
  `verify: the layout contract${source === undefined ? '' : ` ${source}`} has ` +
  `${countOf(problems.length, 'invalid field')} ` +
  'in the tables this run would produce — refused before the run:\n' +
  problems.map((problem) => `- ${problem}`).join('\n') +
  '\nFix the contract and re-run; nothing was run on a device.';

/**
 * The contract file the request names, read and parsed.
 *
 * The path resolves against the process cwd — NOT against averi.yaml's
 * directory, which is where the baselines and the build paths hang
 * (flow/load.ts). The asymmetry is inherited, and is why the read error
 * prints the resolved path beside the one given: a relative contract path
 * next to a `configPath` in another directory is the likely way to get this
 * wrong.
 *
 * A read failure is wrapped: the bare `ENOENT: no such file or directory,
 * open '…'` says neither which argument it is about nor that no device has
 * been touched. A file that reads but is not a contract keeps
 * parseLayoutContract's own wording, which already names the source.
 *
 * `contract` beside `contractPath` is a type error, but a caller without the
 * types would silently get the file; refused here instead, naming both.
 *
 * Both errors speak this module's vocabulary — `contractPath`, the request
 * field — not the MCP tool's (`contract` is its argument name, and mcp/ is
 * above run/). The read error still says in words what the field is, so an
 * agent holding only the tool error knows which argument to fix.
 */
async function loadContract(req: VerificationRequest & { contractPath: string }): Promise<LayoutContract> {
  const { contractPath } = req;
  if ((req as { contract?: unknown }).contract !== undefined) {
    throw new Error(
      'verify: both `contract` and `contractPath` were given — pass one: the path of a contract file, ' +
        'or a contract already in memory; nothing was run on a device.',
    );
  }
  const resolved = resolve(contractPath);
  let raw: string;
  try {
    raw = await readFile(resolved, 'utf8');
  } catch (e) {
    throw new Error(
      `verify: layout contract ${contractPath} could not be read` +
        `${resolved === contractPath ? '' : ` (resolved to ${resolved})`}: ${readFailure(e)} — ` +
        'check `contractPath`, the path given for the layout contract (a relative one resolves against the ' +
        'server\'s working directory, not against averi.yaml); nothing was run on a device.',
    );
  }
  return parseLayoutContract(raw, contractPath);
}

export async function runVerification(
  req: VerificationRequest,
  resolveAdapter: (platform: Platform) => Promise<DeviceAdapter>,
): Promise<VerificationOutput> {
  const { platforms, cfg, env, specs } = req;
  // Read and parsed here, first — one in memory held to the schema a file's
  // is: nothing below may touch a device before the contract is known to
  // exist, to parse, and (next) to carry usable values.
  let contract: LayoutContract | undefined;
  if (req.contractPath !== undefined) contract = await loadContract({ ...req, contractPath: req.contractPath });
  else if (req.contract !== undefined) contract = checkLayoutContract(req.contract);

  // Before any leg starts and before any adapter is resolved: a contract the
  // tables can only answer with FAILED must not cost the device run first.
  // It THROWS — unlike everything after the legs, which is contained — because
  // there is nothing yet to throw away.
  if (contract !== undefined) {
    const problems = contractProblems(contract);
    if (problems.length > 0) throw new Error(contractRefusal(problems, req.contractPath));
  }
  // Same rule for the state and flow names and the environment — run/preflight.ts#preflight
  // has the why: ONE thrown refusal here, before any leg, for what every leg would have failed on.
  // Neither named (or both empty): no run, an empty trace per leg.
  const request = runRequestOf(req.state, req.flow);
  preflight({ cfg, env }, request, req.environment);

  // The run's ONE OCR decision: the text table and every leg's Verifier read
  // with the same engine, or fail closed on the same reason. A Verifier that
  // called `ocrEngineFor` itself would leave a run-level fake unused by the
  // ocr asserts, and a two-platform run would build up to three VisionOcr
  // instances, each probing `swiftc --version` (0.1–0.5 s) before its binary
  // cache. Deciding costs nothing — the engine probes its toolchain on its
  // first read — so a run with no OCR in it still never asks for a compiler.
  const ocr = ocrEngineFor(req.ocrEngine);

  /** The legs' adapters, for the reply's claim note (claims.ts): it closes the last section. */
  const resolved: DeviceAdapter[] = [];
  const runOne = async (p: Platform): Promise<VerificationLeg> => {
    const adapter = await resolveAdapter(p);
    resolved.push(adapter);
    // ONE engine run per leg: the state and the flow share its trace,
    // environment line and recovery budget, so a flow that fails after the
    // state was ensured fails with the state's lines too.
    // One hand-off of the last read for the leg's run and its asserts (ui-tree/read-handoff.ts, docs/adr/0030-a-read-
    // is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md): the state's detect that answered `yes`, or the
    // flow's closing `wait:`, is the screen the first element assert judges — taken as a pass only, fresh otherwise.
    // Per leg, so never across platforms or calls.
    const handOff = new ReadHandOff();
    const trace: TraceEntry[] =
      request === undefined ?
        []
      : await FlowEngine.run(
          cfg,
          adapter,
          { env, environment: req.environment, session: req.session, handOff },
          request,
        );
    // The asserts never reject the leg on a tree read either: with persistentRead: 'fail' a read no wait cures
    // (adapters/types.ts#PersistentReadError, D21 — idb's wedged accessibility service) fails each assert after its
    // one read, its message the detail (VerifierOptions.persistentRead), so the leg still captures its frame below —
    // idb's screenshot works while its tree read is wedged — and asks its health line. That is for a caller whose
    // reply is the assert results themselves; any other, a flow's `assert:` step included, gets the error thrown and
    // terminal.
    const verifier = new Verifier(adapter, { baselineDir: req.baselineDir, ocr, handOff, persistentRead: 'fail' });
    const results = await verifier.assertAll(specs);
    // The frame the leg ended on, captured SETTLED, so the color and text
    // tables are never fed the one frame the color assert's own doc rules
    // out: a mid-animation one. With a contract the tree is read beside it
    // (bounded retry, the transient "null root node" the polling asserts
    // absorb) and the png scale derived once; a failed tree read or
    // device-screen read must NOT reject the leg — that would discard the
    // trace, assert results and screenshot of a minutes-long device run over
    // an optional extra read — so both land on the frame as reasons the
    // tables quote.
    // The capture itself throwing (a dead device's refused screenshot) is
    // caught the same way, by finalFrame: no image, one ⚠ line, the rest kept.
    // With no contract no table needs a tree, so the settled frame the last assert left is the leg's, when it left one
    // and nothing has read or touched the screen since (Verifier.lastFrame, at most a second old; ADR 0030, A250).
    // The health check comes AFTER the frame, on purpose — not beside it, as
    // ensure_state's does (run/commands.ts, D13). A leg's health line is read
    // as the app's state at the END of the frame's settle, or later: an app that
    // dies while the frame settles must read dead here. Run side by side, the
    // question would be answered at the frame's start and could say `true`
    // about an app gone by the time the picture was taken. ensure_state's
    // health line promises nothing about the frame's end, so it can overlap;
    // here overlapping would break that promise to save one pidof a leg (its
    // cost on run/commands.ts#runOnEngine).
    // The exception is the frame captured again below: the app was already not known to run when it was asked, so it
    // is not asked again, and the line is older than that picture.
    const left = contract === undefined ? verifier.lastFrame() : undefined;
    let final = await finalFrame(adapter, { readTree: contract !== undefined, left });
    const health = await appHealth(adapter, cfg);
    // The app may have gone after the frame the assert left: the leg's picture is what the screen shows now.
    if (left !== undefined && (health.state === 'gone' || health.state === 'unknown')) final = await finalFrame(adapter);
    return { trace, results, health: health.line, final };
  };

  const runs = await Promise.allSettled(platforms.map(runOne));

  const sections: string[] = [];
  // PNGs, encoded on the host when a leg's capture was raw pixels (D19, verify/shot.ts) — awaited below, together.
  const screenshots: Promise<Buffer>[] = [];
  platforms.forEach((p, i) => {
    const run = runs[i];
    if (run.status === 'rejected') {
      sections.push(`## ${p}\nFAILED: ${errorMessage(run.reason)}`);
      return;
    }
    const { trace, results, health, final } = run.value;
    // The frame's one note line says the picture below may be mid-animation (the tables that read it say nothing), or
    // that there is no picture at all.
    sections.push(
      legText({
        head: `## ${p}`,
        trace: formatTrace(trace),
        asserts: specs.length === 0 ? undefined : results,
        final,
        health,
      }),
    );
    if (final.frame !== undefined) screenshots.push(final.frame.shot.png());
  });

  if (contract !== undefined) {
    // The colour options are COLOR_OPTIONS, shared with the validation that
    // ran before the legs (see ParityDimension). The three sections are produced
    // the same way — one `paritySection` call each, handed what one leg
    // contributes and what the section says when none could; only the
    // comparator differs.
    if (DIMENSIONS.rect.produced(contract)) {
      sections.push(
        await paritySection(DIMENSIONS.rect.title, platforms, runs, {
          collect: rectLegOf,
          empty: SKIPPED_NO_TREE,
          format: (trees) => formatRectParity(compareRectParity(contract, trees)),
        }),
      );
    }
    if (DIMENSIONS.color.produced(contract)) {
      sections.push(
        await paritySection(DIMENSIONS.color.title, platforms, runs, {
          collect: measuredOf,
          empty: 'SKIPPED: no leg produced both a UI tree and a decodable screenshot.',
          format: (captures) => formatColorParity(compareColorParity(contract, captures, COLOR_OPTIONS)),
        }),
      );
    }
    if (DIMENSIONS.text.produced(contract)) {
      // Inside the guard: a host without OCR prints its one caveat once
      // rather than per leg, and a rect-only contract prints none. The
      // engine is the run's one choice, the one its asserts read with.
      const text = textMeasurement(contract, ocr);
      sections.push(
        await paritySection(DIMENSIONS.text.title, platforms, runs, {
          collect: (leg, p) => {
            const got = withTree(leg, p);
            return 'note' in got ? got : text.measure(p, got.value);
          },
          empty: SKIPPED_NO_TREE,
          runNotes: text.runNotes,
          format: (captures) => formatTextParity(compareTextParity(contract, captures)),
        }),
      );
    }
  }

  sections.push(claimed(resolved, sections.pop() ?? ''));
  return { sections, screenshots: await Promise.all(screenshots) };
}

/** How ONE parity table is built from the legs — handed to `paritySection` at the call that builds it. */
interface SectionBuild<T> {
  /** One leg's artifact with its caveats, or why it cannot contribute one. May be async (the text table runs a recognizer per leg). */
  collect: (leg: VerificationLeg, platform: Platform) => Contribution<T> | Promise<Contribution<T>>;
  /** The section body when NO leg contributed. */
  empty: string;
  /** What the run decided before any leg — why the whole table is degraded (text: no recognizer on this host). */
  runNotes?: string[];
  /** The comparator and its renderer, over the legs that contributed. */
  format: (collected: Partial<Record<Platform, T>>) => string;
}

/**
 * Every parity table has the same shape: collect one artifact per leg, note
 * the legs that cannot contribute, skip when none can, and CONTAIN any
 * collector or comparator error. That containment is the point — a contract
 * that cannot be normalized, or a measurement that throws, must not reject
 * the tool call and throw away the traces, assert results and screenshots of
 * a device run that took minutes. Today's collectors cannot throw (each
 * degrades to a note itself); the catch is for the next one, since `collect`
 * is where a new dimension's measurement lands.
 *
 * The legs are collected in parallel (the text dimension's collector runs a
 * recognizer per leg) and their notes printed in platform order: the run's
 * own notes first (why the whole table is degraded), then each leg's — the
 * leg that could not contribute, or the caveats of the one that did.
 *
 * Exported for its containment test only.
 */
export async function paritySection<T>(
  title: string,
  platforms: Platform[],
  runs: PromiseSettledResult<VerificationLeg>[],
  build: SectionBuild<T>,
): Promise<string> {
  const collected: Partial<Record<Platform, T>> = {};
  const notes: string[] = [...(build.runNotes ?? [])];
  const contributions = await Promise.all(
    platforms.map(async (p, i): Promise<Contribution<T>> => {
      const leg = runs[i];
      if (leg.status === 'rejected') return { note: `(${p} leg failed — compared without it)` };
      try {
        return await build.collect(leg.value, p);
      } catch (e) {
        return { note: `(${p}: ${title} could not be measured — ${errorMessage(e)} — compared without it)` };
      }
    }),
  );
  platforms.forEach((p, i) => {
    const contribution = contributions[i];
    if ('note' in contribution) {
      notes.push(contribution.note);
    } else {
      collected[p] = contribution.value;
      notes.push(...(contribution.notes ?? []));
    }
  });
  const note = notes.length > 0 ? notes.join('\n') + '\n' : '';
  if (Object.keys(collected).length === 0) return `## ${title}\n${note}${build.empty}`;
  let body: string;
  try {
    body = build.format(collected);
  } catch (e) {
    body = `FAILED: ${errorMessage(e)}`;
  }
  return `## ${title}\n${note}${body}`;
}
