import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, posix, win32 } from 'node:path';
import pixelmatch from 'pixelmatch';
import { z } from 'zod';
import { PersistentReadError, type DeviceAdapter, type DeviceScreen, type UiNode } from '../adapters/types.js';
import { describeElementSpec, elementSpecSchema, type ElementSpec } from '../ui-tree/element-spec.js';
import { pollOnVerdict, screenSizeFor, Undecided, type HandedLook, type PollRound } from '../ui-tree/read-tree.js';
import { ReadHandOff } from '../ui-tree/read-handoff.js';
import { durationSchema, formatSeconds, parseDuration } from '../util/duration.js';
import { errorHeadline } from '../util/error-message.js';
import { regexSource } from '../util/regex.js';
import { UserRegexError, userRegex } from '../util/user-regex.js';
import { elementAssertSchema } from './element-assert.js';
import {
  type BaselineFrame,
  captureBaselineFrame,
  captureFrame,
  type Frame,
  ScreenWitness,
  unconfirmedReason,
  unsettledNote,
  unsettledReason,
} from './capture.js';
import { failClosed } from './fail-closed.js';
import { FrameHandOff } from './frame-handoff.js';
import { pollPixels, screenshotFailed } from './pixel-poll.js';
import { asRound, notFound, pollVerdicts, type PollVerdict, type RoundVerdict, type TimedOut } from './poll-verdict.js';
import { colorSampleRect, DEFAULT_TOLERANCE_DE, evaluateColorAssert, normalizeHex, type ColorExpectation } from './color-parity.js';
import { ocrEngineFor, type OcrEngineChoice } from './ocr.js';
import { decodePng, type RawImage } from './png.js';
import { DEFAULT_TOLERANCE_PCT, evaluateRectAssert, type RectExpectation } from './rect-parity.js';
import { measureOcrAssert, type OcrExpectation } from './text-parity.js';
import { statusBandOn } from '../ui-tree/geometry.js';
import { findBySpec, textsOf } from '../ui-tree/selectors.js';
import { absenceVerdict } from '../ui-tree/verdict.js';
import { lastReadOf, missOf, missUndecided, withMissNote } from '../ui-tree/miss.js';
import { textHint } from './text-hint.js';
import { EMPTY_OR_THAT_TEXT, placeholderReadingOf, untoldReadingOf } from '../ui-tree/masked-value.js';
import { subjectWords } from '../ui-tree/node-words.js';

function baselineNameProblem(name: string): string | undefined {
  if (name === '') return 'it is empty';
  if ([...name].some((c) => c.charCodeAt(0) < 0x20 || (c.charCodeAt(0) >= 0x7f && c.charCodeAt(0) <= 0x9f))) return 'it holds a control character';
  if (posix.isAbsolute(name) || win32.isAbsolute(name)) return 'it is an absolute path';
  const segments = name.split(/[\\/]/);
  if (segments.includes('..')) return 'it has a ".." segment';
  if (segments.at(-1) === '') return 'it ends with a path separator';
  return undefined;
}

const baselineName = z.string().superRefine((name, ctx) => {
  const problem = baselineNameProblem(name);
  if (problem !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `not a baseline name: ${problem} — name a file under the platform's baseline directory, e.g. "checkout" or "flows/checkout"`,
    });
  }
});

const screenshotAssert = z
  .object({
    screenshot: z
      .object({
        baseline: baselineName.describe('Baseline name; stored under .averi/baselines/<platform>/'),
        threshold: z.number().min(0).max(1).optional(),
      })
      .strict(),
  })
  .strict();

const rectAssert = z
  .object({
    element: elementSpecSchema,
    rect: z
      .object({
        x: z.number().optional(),
        y: z.number().optional(),
        w: z.number().optional(),
        h: z.number().optional(),
        frameWidth: z.number().positive(),
        tolerancePct: z.number().positive().optional(),
      })
      .strict()
      .refine((r) => [r.x, r.w, r.h].some((v) => v !== undefined), {
        message:
          "rect needs at least one of: x, w, h — y alone can never fail (y is measured but not a failure source; use verify's contract gap rows for vertical position)",
      }),
    timeout: durationSchema.optional(),
  })
  .strict();

const colorAssert = z
  .object({
    element: elementSpecSchema,
    color: z
      .object({
        expected: z
          .string()
          .regex(/^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/, {
            message:
              'expected must be #RRGGBB or #RRGGBBAA (alpha is dropped) — token names resolve in the superrepo layer, put the resolved hex here',
          }),
        deltaE: z.number().positive().optional(),
        sample: z.enum(['dominant', 'patches']).optional(),
        theme: z.enum(['light', 'dark']).optional(),
      })
      .strict(),
    timeout: durationSchema.optional(),
  })
  .strict();

const ocrAssert = z
  .object({
    element: elementSpecSchema,
    ocr: z
      .object({
        text: z.string().optional(),
        match: regexSource().optional(),
        /** In % of screen width. */
        heightPct: z.number().positive().optional(),
        /** Relative to heightPct, in %. */
        tolerancePct: z.number().positive().optional(),
      })
      .strict()
      .refine((o) => o.text !== undefined || o.match !== undefined || o.heightPct !== undefined, {
        message: 'ocr needs at least one of: text, match, heightPct — an empty ocr spec could never fail',
      })
      .refine((o) => !(o.text !== undefined && o.match !== undefined), {
        message: 'ocr takes text OR match, not both',
      }),
    timeout: durationSchema.optional(),
  })
  .strict();

// elementAssertSchema comes after the other element specs: zod quotes one branch's issues, and its unrecognized-key
// error would hide their own messages.
export const assertSpecSchema = z.union([rectAssert, colorAssert, ocrAssert, elementAssertSchema, screenshotAssert]);
export type AssertSpec = z.infer<typeof assertSpecSchema>;

const isPixel = (spec: AssertSpec): boolean => 'color' in spec || 'ocr' in spec;

export interface AssertResult {
  description: string;
  pass: boolean;
  detail?: string;
  readAdvice?: string;
}

export const resultText = (r: AssertResult): string => r.description + (r.detail ? ` — ${r.detail}` : '');

export const DEFAULT_BASELINE_DIR = '.averi/baselines';

export const ASSERT_TIMEOUT_MS = 3_000;

/**
 * Two rounds on the Android emulator, about 4.3 s each with uiautomator's dump: a frame settled over the region only is
 * measured on the next round. docs/bugs/2026-10-06-pixel-assert-default-timeout-fits-no-round-on-device.md
 */
export const PIXEL_ASSERT_TIMEOUT_MS = 12_000;

function contentWords(n: UiNode): string {
  const sole = n.label ?? n.value;
  const reading = placeholderReadingOf(n, n.value);
  const placeholder = reading === undefined ? '' : ` (${PLACEHOLDER_WORDS[reading]})`;
  if (n.label === null || n.value === null || n.value === n.label) return `${subjectWords(n, sole)}${placeholder}`;
  return `${subjectWords(n, n.label)} (value ${subjectWords(n, n.value)}${placeholder})`;
}

const PASSED_ON_PLACEHOLDER = {
  text: `the text found is the field's placeholder: ${EMPTY_OR_THAT_TEXT}; the tree cannot tell which`,
  mask: "the text found is the field's placeholder, or as many typed characters: the tree cannot tell which",
} as const;

const PLACEHOLDER_WORDS = {
  empty: 'its placeholder, shown while the field is empty',
  mask: 'its placeholder, or as many typed characters: the tree cannot tell',
  text: `its placeholder: ${EMPTY_OR_THAT_TEXT}`,
} as const;

export interface VerifierOptions {
  baselineDir?: string;
  pollMs?: number;
  timeoutMs?: number;
  ocr?: OcrEngineChoice;
  handOff?: ReadHandOff;
  handed?: HandedLook;
  /** `throw` stops a flow on the named error; `fail` is for a verify leg, which a throw would lose whole. */
  persistentRead?: PersistentReadMode;
}

export type PersistentReadMode = 'throw' | 'fail';

interface PlannedAssert {
  description: string;
  run: () => Promise<PollVerdict>;
}

interface PollSpec<M = never> {
  timeoutMs: number;
  timeoutDetail: (last: TimedOut<M>) => string;
  missing?: ElementSpec;
  handed?: HandedLook;
}

interface ElementMiss {
  content: string;
  subject: UiNode[];
}

export class Verifier {
  private readonly baselineDir: string;
  private readonly pollMs: number;
  private readonly timeoutMs: number | undefined;
  private ocr: OcrEngineChoice | undefined;
  private readonly handOff: ReadHandOff;
  private readonly frames: FrameHandOff;
  private readonly handed: HandedLook;
  private readonly adapter: DeviceAdapter;
  private readonly persistentRead: PersistentReadMode;

  constructor(adapter: DeviceAdapter, opts: VerifierOptions = {}) {
    this.persistentRead = opts.persistentRead ?? 'throw';
    ({ handOff: this.handOff, adapter: this.adapter } = ReadHandOff.watching(adapter, opts.handOff));
    this.frames = new FrameHandOff(this.handOff);
    this.handed = opts.handed ?? this.handOff.sharedLook;
    this.baselineDir = opts.baselineDir ?? DEFAULT_BASELINE_DIR;
    this.pollMs = opts.pollMs ?? 300;
    this.timeoutMs = opts.timeoutMs;
    this.ocr = opts.ocr;
  }

  async assertAll(specs: AssertSpec[]): Promise<AssertResult[]> {
    const results: AssertResult[] = [];
    for (const [i, spec] of specs.entries()) results.push(await this.assert(spec, specs[i + 1]));
    return results;
  }

  lastFrame(): Frame | undefined {
    return this.frames.picture();
  }

  /**
   * Of the tree asserts only the element assert takes a handed-on read, and only as a pass:
   * docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md
   */
  async assert(spec: AssertSpec, next?: AssertSpec): Promise<AssertResult> {
    return this.handOff.producing(() => this.decided(this.plan(spec, next !== undefined && isPixel(next))));
  }

  private async decided({ description, run }: PlannedAssert): Promise<AssertResult> {
    try {
      const { pass, detail, readAdvice } = await run();
      return { description, pass, detail, ...(readAdvice !== undefined && { readAdvice }) };
    } catch (e) {
      if (this.persistentRead === 'fail' && e instanceof PersistentReadError) {
        return { description, pass: false, detail: e.message };
      }
      if (e instanceof UserRegexError) {
        if (this.persistentRead === 'fail') return { description, pass: false, detail: `no verdict — ${e.message}` };
        throw new Error(`${description}: no verdict — ${e.message}`, { cause: e });
      }
      throw e;
    }
  }

  private plan(spec: AssertSpec, handsOn: boolean): PlannedAssert {
    if ('screenshot' in spec) {
      return this.planScreenshot(spec.screenshot.baseline, spec.screenshot.threshold ?? 0.01);
    }
    const timeoutMs =
      spec.timeout !== undefined ? parseDuration(spec.timeout)
      : (this.timeoutMs ?? (isPixel(spec) ? PIXEL_ASSERT_TIMEOUT_MS : ASSERT_TIMEOUT_MS));
    if ('rect' in spec) return this.planRect(spec.element, spec.rect, timeoutMs);
    if ('color' in spec) return this.planColor(spec.element, spec.color, timeoutMs, handsOn);
    if ('ocr' in spec) return this.planOcr(spec.element, spec.ocr, timeoutMs, handsOn);
    if (spec.absent) return this.planAbsent(spec.element, timeoutMs);
    return this.planElement(spec.element, spec.text, spec.match, spec.error, timeoutMs);
  }

  private planElement(
    element: ElementSpec,
    text: string | undefined,
    match: string | undefined,
    error: string | undefined,
    timeoutMs: number,
  ): PlannedAssert {
    const wants =
      text !== undefined ? ` with text ${JSON.stringify(text)}`
      : match !== undefined ? ` matching /${match}/`
      : error !== undefined ? ` with error ${JSON.stringify(error)}`
      : '';
    const description = `element ${describeElementSpec(element)}${wants} exists`;
    const pattern = match === undefined ? undefined : userRegex(match);
    // Through `textsOf`: a masked reading is all bullets there, so the assert is no oracle for what they hide.
    const anyContentMatches = (found: readonly UiNode[]): boolean => {
      if (text === undefined && pattern !== undefined) return pattern.some(found.flatMap(textsOf));
      if (text !== undefined) return found.some((n) => textsOf(n).includes(text));
      return found.some((n) => error === undefined || n.error === error);
    };
    // What a pass cannot tell: a secure field's reading may be its placeholder or typed text.
    const untoldBy = (found: readonly UiNode[]): 'mask' | 'text' | undefined => {
      if (!found.some((n) => untoldReadingOf(n) !== undefined)) return undefined;
      const passesWithoutReading = (n: UiNode): boolean => {
        const label = n.label?.trim() === n.value?.trim() ? null : n.label;
        const rest = findBySpec({ ...n, label, value: null, children: [] }, element);
        return rest.length > 0 && anyContentMatches(rest);
      };
      const untold = found.filter((n) => anyContentMatches([n])).map((n) => (passesWithoutReading(n) ? undefined : untoldReadingOf(n)));
      return untold.includes(undefined) ? undefined : untold.find((u) => u !== undefined);
    };
    const exactText =
      text ?? (match === undefined && error === undefined ? (element.text ?? element.label) : undefined);
    const run = (): Promise<PollVerdict> =>
      this.treePoll<ElementMiss>(
        (tree) => {
          const found = findBySpec(tree, element);
          if (anyContentMatches(found)) {
            const untold = untoldBy(found);
            return untold === undefined ? { pass: true } : { pass: true, detail: PASSED_ON_PLACEHOLDER[untold] };
          }
          if (found.length === 0) return undefined;
          const content = found
            .slice(0, 3)
            .map((n) => (error !== undefined ? JSON.stringify(n.error ?? null) : contentWords(n)))
            .join(', ');
          return { pass: false, miss: { content, subject: found } };
        },
        {
          timeoutMs,
          missing: element,
          handed: this.handed,
          timeoutDetail: ({ miss, readError, lastTree }) => {
            if (readError !== undefined) return notFound(timeoutMs, { readError }, element);
            const base =
              miss !== undefined ?
                `element found but ${error !== undefined ? 'error' : 'content'} was: ${miss.content}`
              : notFound(timeoutMs, { lastTree }, element);
            const hint =
              exactText === undefined ? undefined
              : miss !== undefined ? textHint(exactText, { subject: miss.subject })
              : lastTree !== undefined ? textHint(exactText, { tree: lastTree })
              : undefined;
            return hint === undefined ? base : `${base}\n  ${hint}`;
          },
        },
      );
    return { description, run };
  }

  private planRect(element: ElementSpec, expected: RectExpectation, timeoutMs: number): PlannedAssert {
    const tolerance = expected.tolerancePct ?? DEFAULT_TOLERANCE_PCT;
    const description = `element ${describeElementSpec(element)} rect within ${tolerance}% of screen width (figma frame ${expected.frameWidth})`;
    const run = async (): Promise<PollVerdict> => {
      const witness = await ScreenWitness.read(this.adapter);
      return this.treePoll<string>(
        async (tree) => {
          const found = findBySpec(tree, element);
          return found.length === 0 ? undefined : asRound(evaluateRectAssert(found[0].rect, expected, await witness.judge(tree)));
        },
        {
          timeoutMs,
          missing: element,
          timeoutDetail: ({ miss, ...last }) => miss ?? notFound(timeoutMs, last, element),
        },
      );
    };
    return { description, run };
  }

  private planOcr(element: ElementSpec, expectation: OcrExpectation, timeoutMs: number, handsOn: boolean): PlannedAssert {
    const wants = [
      expectation.text !== undefined ? `text ${JSON.stringify(expectation.text)}` : undefined,
      expectation.match !== undefined ? `matching /${expectation.match}/` : undefined,
      expectation.heightPct !== undefined ? `ink height ${expectation.heightPct}% of width` : undefined,
    ].filter((v): v is string => v !== undefined);
    const description = `element ${describeElementSpec(element)} renders ${wants.join(' and ')}`;
    const run = async (): Promise<PollVerdict> => {
      const { engine, unavailable } = (this.ocr ??= ocrEngineFor());
      if (unavailable !== undefined) return { pass: false, detail: failClosed(unavailable, 'rendered text') };
      return pollPixels(this.adapter, {
        element,
        timeoutMs,
        pollMs: this.pollMs,
        unchecked: 'rendered text',
        glyphs: true,
        measure: (input) => measureOcrAssert(engine, input, expectation),
        frames: this.frames,
        handsOn,
      });
    };
    return { description, run };
  }

  private planColor(element: ElementSpec, expectation: ColorExpectation, timeoutMs: number, handsOn: boolean): PlannedAssert {
    const tol = expectation.deltaE ?? DEFAULT_TOLERANCE_DE;
    const expectedHex = normalizeHex(expectation.expected);
    const description =
      `element ${describeElementSpec(element)} fill within dE00 ${tol} of ${expectedHex}` +
      (expectation.theme !== undefined ? ` (${expectation.theme} theme)` : '');
    const run = (): Promise<PollVerdict> =>
      pollPixels(this.adapter, {
        element,
        timeoutMs,
        pollMs: this.pollMs,
        unchecked: 'color',
        reads: colorSampleRect,
        measure: ({ rect, measured }) => evaluateColorAssert(rect, expectation, measured),
        frames: this.frames,
        handsOn,
      });
    return { description, run };
  }

  private treePoll<M = never>(
    evaluate: (tree: UiNode, round: PollRound) => RoundVerdict<M> | typeof Undecided | undefined | Promise<RoundVerdict<M> | typeof Undecided | undefined>,
    spec: PollSpec<M>,
  ): Promise<PollVerdict> {
    const { missing } = spec;
    return pollVerdicts(this.adapter, evaluate, {
      timeoutMs: spec.timeoutMs,
      pollMs: this.pollMs,
      ...spec.handed,
      ...(missing !== undefined && { missing: (miss: M | undefined) => (miss === undefined ? missing : undefined) }),
      timeoutDetail: spec.timeoutDetail,
    });
  }

  private planAbsent(element: ElementSpec, timeoutMs: number): PlannedAssert {
    const description = `element ${describeElementSpec(element)} is absent`;
    const run = async (): Promise<PollVerdict> => {
      const screenSize = (opts?: { fresh: true }): Promise<DeviceScreen> => screenSizeFor((o) => this.adapter.viewport(o), opts);
      let viewport: DeviceScreen | undefined;
      return this.treePoll(
        async (tree) => {
          viewport ??= await screenSize();
          const found = findBySpec(tree, element);
          let verdict = absenceVerdict(found, viewport, tree);
          if (verdict === 'yes' && found.length > 0) {
            // The held size is stale after a fold or `wm size`.
            viewport = await screenSize({ fresh: true });
            verdict = absenceVerdict(found, viewport, tree);
          }
          return pollOnVerdict(verdict, {
            pass: true,
            detail:
              found.length > 0 ? `${found.length} node(s) in tree but none is on the screen` : undefined,
          });
        },
        {
          timeoutMs,
          // An unreadable or bare last tree is no evidence of absence, so it outranks "still visible".
          timeoutDetail: (last) => {
            const miss = missOf(lastReadOf(last));
            return missUndecided(miss) ? withMissNote(`could not verify within ${formatSeconds(timeoutMs)}`, miss) : `still visible after ${formatSeconds(timeoutMs)}`;
          },
        },
      );
    };
    return { description, run };
  }

  private planScreenshot(name: string, threshold: number): PlannedAssert {
    return {
      description: `screenshot matches baseline "${name}" (threshold ${threshold * 100}%)`,
      run: () => this.screenshotVerdict(name, threshold),
    };
  }

  private async screenshotVerdict(name: string, threshold: number): Promise<PollVerdict> {
    const path = join(this.baselineDir, this.adapter.platform, `${name}.png`);
    // Read before the capture: only a missing file means create, and creation captures differently. A diff keeps its
    // verdict on an unsettled frame, since the threshold is there for a caret or a clock. Every failure here is a
    // failed result: a throw would lose the whole verify leg.
    let baseline: Buffer;
    try {
      baseline = await readFile(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return this.createdBaseline(path);
      return { pass: false, detail: failClosed(`could not read baseline ${path}: ${errorHeadline(e)}`, 'baseline match') };
    }
    let a: RawImage;
    try {
      a = decodePng(baseline);
    } catch (e) {
      return {
        pass: false,
        detail: failClosed(`baseline ${path} does not decode (${errorHeadline(e)}) — delete it to re-baseline`, 'baseline match'),
      };
    }
    let frame: Frame;
    try {
      frame = await captureFrame(this.adapter);
    } catch (e) {
      return { pass: false, detail: screenshotFailed(errorHeadline(e), 'baseline match') };
    }
    const note = unsettledNote(frame);
    const withNote = (detail: string): string => (note === undefined ? detail : `${detail}\n${note}`);

    let b: RawImage;
    try {
      b = frame.shot.decode();
    } catch (e) {
      const reason = `the device's png does not decode (${errorHeadline(e)}) — re-run; if it repeats, capture one by hand on the device and open it`;
      return { pass: false, detail: withNote(screenshotFailed(reason, 'baseline match')) };
    }
    if (a.width !== b.width || a.height !== b.height) {
      return {
        pass: false,
        detail: withNote(`size mismatch: baseline ${a.width}x${a.height}, current ${b.width}x${b.height}`),
      };
    }
    const band = this.adapter.platform === 'ios' ? await iosBandRows(this.adapter, a.width, a.height) : 0;
    const from = band * a.width * 4;
    const rows = a.height - band;
    const diffPixels = pixelmatch(a.data.subarray(from), b.data.subarray(from), undefined, a.width, rows, { threshold: 0.1 });
    const ratio = diffPixels / (a.width * rows);
    const pct = (ratio * 100).toFixed(2);
    return {
      pass: ratio <= threshold,
      detail: withNote(`${pct}% of pixels differ${band > 0 ? ` (status band excluded: the top ${band} px rows)` : ''}`),
    };
  }

  private async createdBaseline(path: string): Promise<PollVerdict> {
    let candidate: BaselineFrame;
    try {
      candidate = await captureBaselineFrame(this.adapter);
    } catch (e) {
      return { pass: false, detail: screenshotFailed(errorHeadline(e), 'baseline match') };
    }
    // Not `confirmed === false`: an `unjudged` frame has no such field and must not be stored.
    if (candidate.confirmed !== true) {
      return { pass: false, detail: `baseline not created: ${baselineRefusal(candidate)}` };
    }
    let png: Buffer;
    try {
      png = await candidate.shot.png();
    } catch (e) {
      return { pass: false, detail: `baseline not created: the device's png could not be encoded (${errorHeadline(e)})` };
    }
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, png);
    } catch (e) {
      return { pass: false, detail: `baseline not created: could not write ${path}: ${errorHeadline(e)}` };
    }
    return { pass: true, detail: `baseline created at ${path}` };
  }
}

/**
 * idb draws the Dynamic Island into a screenshot where simctl shows the background: 1.2 % of the frame, over the
 * default threshold. So the status band is left out of both images.
 */
async function iosBandRows(adapter: DeviceAdapter, width: number, height: number): Promise<number> {
  let viewport;
  try {
    viewport = await adapter.viewport();
  } catch {
    return 0;
  }
  const turned = width > height !== viewport.width > viewport.height;
  const held = turned ? { width: viewport.height, height: viewport.width } : { width: viewport.width, height: viewport.height };
  const statusBand = statusBandOn(viewport, held);
  if (!(statusBand > 0) || !(held.width > 0) || !(held.height > 0)) return 0;
  const scale = width / held.width;
  if (Math.abs(height / held.height - scale) > 0.02 * scale) return 0;
  const rows = Math.ceil(statusBand * scale);
  return rows < height ? rows : 0;
}

function baselineRefusal(frame: BaselineFrame): string {
  switch (frame.stability) {
    case 'moving':
      return `${unsettledReason(frame)} (a baseline of a moving screen would fail every later run)`;
    case 'settled':
      return `${unconfirmedReason(frame)} (a baseline holding one phase of it would pass or fail every later run by that phase)`;
    case 'unjudged':
      return `the screen was not judged: ${frame.captures} capture before the deadline, too few to say whether it was still (a baseline needs a settled pair and its confirmation window); re-run with more time`;
  }
}
