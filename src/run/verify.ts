import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DeviceAdapter, Platform } from '../adapters/types.js';
import type { AveriConfig } from '../flow/config.js';
import type { EnvValues } from '../flow/credentials.js';
import { preflight } from './preflight.js';
import { formatTrace, FlowEngine, runRequestOf, type EngineContext, type TraceEntry } from '../flow/engine.js';
import { Verifier, type AssertResult, type AssertSpec } from '../verify/assert.js';
import { appHealth } from './app-health.js';
import { secretsOf } from './log-secrets.js';
import { finalFrame, legText, type FinalFrame } from './run-reply.js';
import { ReadHandOff } from '../ui-tree/read-handoff.js';
import { errorMessage } from '../util/error-message.js';
import { readFailure } from '../util/read-failure.js';
import type { MeasuredFrame, TreeFrame } from '../verify/capture.js';
import {
  colorAnchorsCompared,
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
  rectAnchorsCompared,
  validateRectContract,
  type RectLeg,
} from '../verify/rect-parity.js';
import {
  compareTextParity,
  contractHasTextAnchors,
  formatTextParity,
  textAnchorsCompared,
  textMeasurement,
  validateTextContract,
} from '../verify/text-parity.js';
import type { Contribution } from '../verify/contribution.js';
import { countOf } from '../util/count.js';
import { claimed } from './claims.js';

interface VerificationRequestBase extends EngineContext {
  /** Already deduped, android before ios. */
  platforms: Platform[];
  cfg: AveriConfig;
  env: EnvValues;
  specs: AssertSpec[];
  state?: string;
  flow?: string;
  baselineDir: string;
  /** A flow's `assert:` steps build their own Verifier and do not use it. */
  ocrEngine?: OcrEngine;
}

type ContractInput =
  | { contractPath?: string; contract?: never }
  | { contract?: LayoutContract; contractPath?: never };

export type VerificationRequest = VerificationRequestBase & ContractInput;

export interface VerificationOutput {
  sections: string[];
  /** In platform order; a leg without a picture has none. */
  screenshots: Buffer[];
}

type VerificationLeg = {
  trace: TraceEntry[];
  results: AssertResult[];
  health: string;
  final: FinalFrame;
};

const noTreeNote = (p: Platform, reason: string): string =>
  `(${p}: UI tree read failed — ${reason} — compared without it)`;

const withTree = (leg: VerificationLeg, p: Platform): Contribution<TreeFrame> => {
  const { frame, failed } = leg.final;
  if (frame === undefined) return { note: `(${p}: no screenshot — ${failed} — compared without it)` };
  const m = frame.measured;
  if (m?.tree !== undefined) return { value: { ...frame, measured: m } };
  return { note: noTreeNote(p, m?.error ?? 'no UI tree was read for this leg') };
};

/** Needs no pixels: a png that did not decode costs this table nothing. */
const rectLegOf = (leg: VerificationLeg, p: Platform): Contribution<RectLeg> => {
  const got = withTree(leg, p);
  if ('note' in got) return got;
  const { tree, window } = got.value.measured;
  return { value: { tree, window } };
};

const measuredOf = (leg: VerificationLeg, p: Platform): Contribution<MeasuredFrame> => {
  const got = withTree(leg, p);
  if ('note' in got) return got;
  const m = got.value.measured;
  return m.error === undefined ? { value: m } : { note: `(${p}: ${m.error} — compared without it)` };
};

/**
 * `produced` decides both whose fields are validated before the legs and which tables follow them: with two predicates
 * a run could be refused over a field no table reads.
 */
interface ParityDimension {
  title: string;
  produced: (contract: LayoutContract) => boolean;
  validate: (contract: LayoutContract) => string[];
}

/**
 * One object for the validation and the comparison: the theme picks the contract key both read. Always light: averi
 * cannot switch the device's theme.
 */
const COLOR_OPTIONS: ColorParityOptions = { theme: 'light' };

const DIMENSIONS: { rect: ParityDimension; color: ParityDimension; text: ParityDimension } = {
  rect: {
    title: 'rect parity',
    produced: () => true,
    validate: validateRectContract,
  },
  color: {
    title: 'color parity',
    produced: contractHasColorAnchors,
    validate: (contract) => validateColorContract(contract, COLOR_OPTIONS),
  },
  text: {
    title: 'text parity',
    produced: contractHasTextAnchors,
    validate: validateTextContract,
  },
};

const SKIPPED_NO_TREE = 'SKIPPED: no leg produced a UI tree.';

const PARITY_COMPARED_NOTHING =
  "## parity\nFAILED: the contract's tables compared nothing — not one anchor was compared in any table, so this run says " +
  "nothing about parity; the platforms' own results above stand. Each table names its cause: for MISSING anchors check " +
  "the contract's ids with ui_snapshot and end the run on their screen (state, flow); for a SKIPPED or FAILED table fix " +
  'the reason it gives, a platform that FAILED first; then re-run.';

const dimensionProblems = (d: ParityDimension, contract: LayoutContract): string[] =>
  d.produced(contract) ? d.validate(contract) : [];

/** Asked before the legs: the comparators would find the same problems only after minutes of device work. */
export function contractProblems(contract: LayoutContract): string[] {
  return [
    ...dimensionProblems(DIMENSIONS.rect, contract),
    ...dimensionProblems(DIMENSIONS.color, contract),
    ...dimensionProblems(DIMENSIONS.text, contract),
  ];
}

const contractRefusal = (problems: string[], source?: string): string =>
  `verify: the layout contract${source === undefined ? '' : ` ${source}`} has ` +
  `${countOf(problems.length, 'invalid field')} ` +
  'in the tables this run would produce — refused before the run:\n' +
  problems.map((problem) => `- ${problem}`).join('\n') +
  '\nFix the contract and re-run; nothing was run on a device.';

/**
 * The path resolves against the working directory, not averi.yaml's as the baselines do, so the error prints both
 * forms.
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
  let contract: LayoutContract | undefined;
  if (req.contractPath !== undefined) contract = await loadContract({ ...req, contractPath: req.contractPath });
  else if (req.contract !== undefined) contract = checkLayoutContract(req.contract);

  // Whatever can be refused without a device is refused before the legs.
  if (contract !== undefined) {
    const problems = contractProblems(contract);
    if (problems.length > 0) throw new Error(contractRefusal(problems, req.contractPath));
  }
  const request = runRequestOf(req.state, req.flow);
  preflight({ cfg, env }, request, req.environment);

  // One choice for the run: each new engine would probe the Swift toolchain again, and a fake would miss the ocr
  // asserts.
  const ocr = ocrEngineFor(req.ocrEngine);

  const resolved: DeviceAdapter[] = [];
  const runOne = async (p: Platform): Promise<VerificationLeg> => {
    const adapter = await resolveAdapter(p);
    resolved.push(adapter);
    // One hand-off per leg, never across platforms. docs/adr/0030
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
    // An unreadable tree fails each assert, not the leg, which still gets its frame and health line.
    const verifier = new Verifier(adapter, { baselineDir: req.baselineDir, ocr, handOff, persistentRead: 'fail' });
    const results = await verifier.assertAll(specs);
    // The health check comes after the frame, not beside it: an app that dies while the frame settles must read dead. A
    // contract's tables need a tree, so only a run without one may reuse the frame the last assert left. docs/adr/0030
    const left = contract === undefined ? verifier.lastFrame() : undefined;
    let final = await finalFrame(adapter, { readTree: contract !== undefined, left });
    const health = await appHealth(adapter, cfg, () => secretsOf({ cfg, env }));
    // The app may have gone after the frame the assert left: show what the screen shows now.
    if (left !== undefined && (health.state === 'gone' || health.state === 'unknown')) final = await finalFrame(adapter);
    return { trace, results, health: health.line, final };
  };

  const runs = await Promise.allSettled(platforms.map(runOne));

  const sections: string[] = [];
  const screenshots: Promise<Buffer>[] = [];
  platforms.forEach((p, i) => {
    const run = runs[i];
    if (run.status === 'rejected') {
      sections.push(`## ${p}\nFAILED: ${errorMessage(run.reason)}`);
      return;
    }
    const { trace, results, health, final } = run.value;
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
    const tables: ParityTable[] = [];
    if (DIMENSIONS.rect.produced(contract)) {
      tables.push(
        await parityTable(DIMENSIONS.rect.title, platforms, runs, {
          collect: rectLegOf,
          empty: SKIPPED_NO_TREE,
          compare: (trees) => {
            const result = compareRectParity(contract, trees);
            return { body: formatRectParity(result), anchorsCompared: rectAnchorsCompared(result) };
          },
        }),
      );
    }
    if (DIMENSIONS.color.produced(contract)) {
      tables.push(
        await parityTable(DIMENSIONS.color.title, platforms, runs, {
          collect: measuredOf,
          empty: 'SKIPPED: no leg produced both a UI tree and a decodable screenshot.',
          compare: (captures) => {
            const result = compareColorParity(contract, captures, COLOR_OPTIONS);
            return { body: formatColorParity(result), anchorsCompared: colorAnchorsCompared(result) };
          },
        }),
      );
    }
    if (DIMENSIONS.text.produced(contract)) {
      // Once for the table, not per leg: a host without OCR prints one caveat.
      const text = textMeasurement(contract, ocr);
      tables.push(
        await parityTable(DIMENSIONS.text.title, platforms, runs, {
          collect: (leg, p) => {
            const got = withTree(leg, p);
            return 'note' in got ? got : text.measure(p, got.value);
          },
          empty: SKIPPED_NO_TREE,
          runNotes: text.runNotes,
          compare: (captures) => {
            const result = compareTextParity(contract, captures);
            return { body: formatTextParity(result), anchorsCompared: textAnchorsCompared(result) };
          },
        }),
      );
    }
    sections.push(...tables.map((table) => table.section));
    // On one platform an anchor without a pinned value has nothing to be compared with, by design.
    const betweenPlatforms = platforms.length > 1;
    if (betweenPlatforms && tables.every((table) => table.anchorsCompared === 0)) sections.push(PARITY_COMPARED_NOTHING);
  }

  sections.push(claimed(resolved, sections.pop() ?? ''));
  return { sections, screenshots: await Promise.all(screenshots) };
}

interface TableBuild<T> {
  collect: (leg: VerificationLeg, platform: Platform) => Contribution<T> | Promise<Contribution<T>>;
  empty: string;
  runNotes?: string[];
  compare: (collected: Partial<Record<Platform, T>>) => { body: string; anchorsCompared: number };
}

interface ParityTable {
  section: string;
  anchorsCompared: number;
}

/**
 * Contains every error: a table that throws must not discard the traces and results of a device run that took minutes.
 */
export async function parityTable<T>(
  title: string,
  platforms: Platform[],
  runs: PromiseSettledResult<VerificationLeg>[],
  build: TableBuild<T>,
): Promise<ParityTable> {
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
  const table = (body: string, anchorsCompared: number): ParityTable => ({ section: `## ${title}\n${note}${body}`, anchorsCompared });
  if (Object.keys(collected).length === 0) return table(build.empty, 0);
  try {
    const { body, anchorsCompared } = build.compare(collected);
    return table(body, anchorsCompared);
  } catch (e) {
    return table(`FAILED: ${errorMessage(e)}`, 0);
  }
}
