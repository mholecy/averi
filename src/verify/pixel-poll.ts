import { type DeviceAdapter, type Rect, type UiNode } from '../adapters/types.js';
import type { ElementSpec } from '../ui-tree/element-spec.js';
import { rectText, sameRect } from '../ui-tree/geometry.js';
import { isUntold } from '../ui-tree/scroll-clips.js';
import type { KeyboardLine } from '../ui-tree/keyboard-position.js';
import { judgedWithOrder, type OrderEyes, type PairQuestion } from '../ui-tree/eyes.js';
import { readKeyboard } from '../ui-tree/keyboard-cover.js';
import { lookOn, type Look } from '../ui-tree/look.js';
import { ownContent, ownContentText, type OwnContent } from '../ui-tree/listed-beside.js';
import type { OrderSeen } from '../ui-tree/seen-order.js';
import { treeFingerprint } from '../ui-tree/screen-identity.js';
import { findBySpec } from '../ui-tree/selectors.js';
import type { KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import type { PixelRegionOf } from '../ui-tree/standing.js';
import { judgedScreen, usableScreen, type UsableScreen } from '../ui-tree/usable-screen.js';
import { captureFrame, isMoving, unsettledReason, type Frame, type MeasuredFrame, type TreeFrame } from './capture.js';
import { apartOfFrame, orderOfFrame, screenshotUntold, untoldAll } from './eyes.js';
import { failClosed, type Unchecked } from './fail-closed.js';
import type { FrameHandOff, SharedRound, StillFrame } from './frame-handoff.js';
import { monotonicNow } from '../util/clock.js';
import { formatSeconds } from '../util/duration.js';
import { errorHeadline } from '../util/error-message.js';
import { asRound, notFound, pollVerdicts, type PixelMeasureInput, type PollVerdict, type RoundVerdict, type TimedOut, type Withdraw } from './poll-verdict.js';
import { keyboardOver, pixelMissText } from './pixel-text.js';
import { captureShot, type Shot } from './shot.js';

/**
 * A round past the deadline captures and queries nothing. A capture the adapter refuses is final; a png that does not
 * decode is a miss, since it may have raced a transition.
 * docs/adr/0010-pixel-assert-keyboard-first.md
 */

interface PixelPollSpec {
  element: ElementSpec;
  timeoutMs: number;
  /** Never the stability delay, which is `verify/capture.ts#STABILITY_DELAY_MS`. */
  pollMs: number;
  unchecked: Exclude<Unchecked, 'geometry'>;
  reads?: PixelRegionOf;
  /**
   * Glyphs cut at the navigation bar fail closed; a colour sample of what shows stays true.
   * docs/adr/0009-android-navigation-band.md
   */
  glyphs?: boolean;
  measure: (input: PixelMeasureInput) => Promise<PollVerdict> | PollVerdict;
  frames: FrameHandOff;
  /** A pixel assert follows: worth the extra capture that proves this round. */
  handsOn: boolean;
}

class PixelPollMemory {
  private foundSilently: 'cut' | 'unconfirmed' | undefined;
  private mostCaptures = 0;
  private slowestRoundMs = 0;
  private lastRect: Rect | undefined;

  constructor(private readonly unchecked: PixelPollSpec['unchecked']) {}

  /**
   * Found at A, gone, back at A is two appearances. A failed tree read never gets here, so it does not break the
   * confirmation.
   */
  forgetRect(): void {
    this.lastRect = undefined;
  }

  foundAt(rect: Rect): Rect | undefined {
    const previous = this.lastRect;
    this.lastRect = { ...rect };
    return previous;
  }

  unconfirmed(previous: Rect | undefined, rect: Rect): PollVerdict | undefined {
    if (previous === undefined) {
      this.foundSilently = 'unconfirmed';
      return undefined;
    }
    const reason =
      `the element moved between tree reads (${rectText(previous)} → ${rectText(rect)}) while only its own region, ` +
      'not the whole screen, held still — the crop may sit where the element was, not where it is; let it come to rest and re-run';
    return { pass: false, detail: failClosed(reason, this.unchecked) };
  }

  roundTook(ms: number): void {
    this.slowestRoundMs = Math.max(this.slowestRoundMs, ms);
  }

  outOfTime(deadline: number): boolean {
    if (monotonicNow() < deadline) return false;
    this.foundSilently = 'cut';
    return true;
  }

  /** An answer that unlocks is never kept: the pixels may change while the tree reads the same. */
  keptOrder(tree: UiNode): KeptOrder {
    let fingerprint: string | undefined;
    const keyOf = (q: PairQuestion): string => `${(fingerprint ??= treeFingerprint(tree))} ${JSON.stringify(q.pairs.map((p) => [p.peer.rect, p.overlap]))}`;
    return {
      answer: (q) => {
        const kept = this.order;
        if (kept === undefined || kept.key !== keyOf(q) || kept.seen.length !== q.pairs.length) return undefined;
        return q.pairs.map((p, i) => ({ ...kept.seen[i]!, peer: p.peer }));
      },
      keep: (q, seen) => {
        this.order = seen.some(unlocks) ? undefined : { key: keyOf(q), seen };
      },
    };
  }

  private order: { key: string; seen: readonly OrderSeen[] } | undefined;

  coveredMiss(reason: string): RoundVerdict<PixelMiss> {
    return { pass: false, miss: { detail: failClosed(reason, this.unchecked), covered: true } };
  }

  unsettled(frame: Pick<Frame, 'stability' | 'captures'>): PollVerdict | undefined {
    if (!isMoving(frame)) {
      this.foundSilently = 'cut';
      return undefined;
    }
    this.mostCaptures = Math.max(this.mostCaptures, frame.captures);
    return { pass: false, detail: failClosed(unsettledReason({ captures: this.mostCaptures }), this.unchecked) };
  }

  timeoutDetail(timeoutMs: number, last: TimedOut<PixelMiss>, element: ElementSpec): string {
    if (this.wordsNotFound(last.miss)) return notFound(timeoutMs, last, element);
    if (last.miss !== undefined) return last.miss.detail;
    const roundCost = `the slowest round — a tree read and its captures — took ${formatSeconds(this.slowestRoundMs)} here`;
    if (this.foundSilently === 'unconfirmed') {
      return (
        `element found and its region held still, but no time was left within ${formatSeconds(timeoutMs)} to confirm its position ` +
        `with a second tree read (${roundCost}) — raise this assert timeout or let the screen come to rest`
      );
    }
    return `element found, but no time was left within ${formatSeconds(timeoutMs)} to capture a settled frame (${roundCost}) — raise this assert timeout`;
  }

  wordsNotFound(miss: PixelMiss | undefined): boolean {
    return miss === undefined && this.foundSilently === undefined;
  }
}

/** `covered`: the one miss a later round withdraws. */
interface PixelMiss {
  detail: string;
  covered?: true;
}

const namingContent = (verdict: PollVerdict, content: readonly OwnContent[]): PollVerdict =>
  verdict.pass && content.length > 0 ? { ...verdict, detail: `${verdict.detail ?? ''} — ${content.map(ownContentText).join('; ')}` } : verdict;

const pixelRound = (verdict: PollVerdict | undefined): RoundVerdict<PixelMiss> | undefined => {
  const round = asRound(verdict);
  return round === undefined || round.pass || round.final ? round : { pass: false, miss: { detail: round.miss } };
};

/**
 * The keyboard first: its remedy is no scroll.
 * docs/adr/0010-pixel-assert-keyboard-first.md
 */
export async function overElement(
  adapter: Pick<DeviceAdapter, 'viewport'>,
  look: Look,
  element: UiNode,
  { reads = (rect) => rect, glyphs = false, judgedOn = () => {}, eyes }: { reads?: PixelRegionOf; glyphs?: boolean; judgedOn?: (screen: UsableScreen) => void; eyes?: OrderEyes } = {},
): Promise<string | undefined> {
  const { reading } = look;
  const frame = await reading.overlapping(element.rect, element);
  if (frame !== undefined) return keyboardOver(element.rect, frame, reading.remedy);
  return judgeOver(adapter, look, element, { reads, glyphs, judgedOn, eyes, keyboard: { line: look.keyboard.line(element), remedy: reading.remedy } });
}

async function judgeOver(
  adapter: Pick<DeviceAdapter, 'viewport'>,
  look: Look,
  element: UiNode,
  { reads, glyphs, judgedOn, eyes, keyboard }: { reads: PixelRegionOf; glyphs: boolean; judgedOn: (screen: UsableScreen) => void; eyes: OrderEyes | undefined; keyboard: { line: KeyboardLine | undefined; remedy: KeyboardRemedy } },
): Promise<string | undefined> {
  const usable = judgedScreen(await usableScreen(adapter, look), look.tree);
  judgedOn(usable);
  const purpose = { of: 'pixel', reads, glyphs, ...(keyboard.line !== undefined && { keyboardTop: keyboard.line }) } as const;
  const standing = await judgedWithOrder(look, element, eyes, (seen) => seen.scene.standing(element, usable, purpose));
  if (standing.kind === 'reachable') return undefined;
  return pixelMissText(standing, element, keyboard.remedy);
}

const unlocks = (seen: OrderSeen): boolean => seen.seen === 'over' || seen.seen === 'clear';

interface KeptOrder {
  answer(question: PairQuestion): readonly OrderSeen[] | undefined;
  keep(question: PairQuestion, seen: readonly OrderSeen[]): void;
}

/**
 * Judged only on a frame settled over the whole screen: what it reads lies outside the element's region. A failed
 * capture is untold and does not end the poll.
 */
async function orderOnCapture(question: PairQuestion, kept: KeptOrder, capture: () => Promise<TreeFrame>): Promise<readonly OrderSeen[]> {
  const known = kept.answer(question);
  if (known !== undefined) return known;
  let frame: TreeFrame;
  try {
    frame = await capture();
  } catch (e) {
    return untoldAll(question, screenshotUntold(e));
  }
  if (frame.stability !== 'settled') return untoldAll(question, 'the screen did not settle');
  if (frame.settledOver === 'region') return untoldAll(question, 'only the element held still, not the screen around it');
  if (frame.measured.error !== undefined) return untoldAll(question, frame.measured.error);
  const seen = orderOfFrame(frame.measured, question);
  kept.keep(question, seen);
  return seen;
}

/**
 * A frame settled over the region only is enough here: a strip beside it that still moves is no plain strip.
 * docs/bugs/2026-10-16-lab-ios-idb-lists-no-scroll-view-rows-past-its-clip-read-as-drawn.md
 */
function blendsUntold(look: Look, element: UiNode, frame: MeasuredFrame, region: Rect): string | undefined {
  if (!isUntold(look.scene.clips.drawnIn(element))) return undefined;
  const seen = apartOfFrame(frame, region);
  if (seen.seen !== 'blends') return undefined;
  return `its region reads as the screen beside it (${seen.colour}): idb lists no scroll view to say it is drawn there — it may lie outside one; measure it under treeSource: wda`;
}

export const screenshotFailed = (reason: string, unchecked: Unchecked): string =>
  failClosed(`screenshot failed: ${reason}`, unchecked);

/**
 * Android's keyboard is in no tree: only the same answer before and after the frame says what the frame shows of it.
 */
async function sameKeyboard(adapter: Pick<DeviceAdapter, 'keyboard' | 'keyboardAdvice'>, { tree, reading }: Look): Promise<boolean> {
  if (adapter.keyboard === undefined) return true;
  const now = readKeyboard(adapter, tree);
  const state = await reading.anywhere();
  if (state === 'unknown' || state !== (await now.anywhere())) return false;
  const [then, here] = [(await reading.cover())?.rects ?? [], (await now.cover())?.rects ?? []];
  return then.length === here.length && then.every((r, i) => sameRect(r, here[i]!));
}

/**
 * The look is handed on only when a capture taken before the first tree equals the settled frame: else the next assert
 * could measure its element where it no longer is.
 * docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md
 */
export async function pollPixels(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'uiTree' | 'viewport' | 'keyboard' | 'keyboardAdvice' | 'focusedWindow'>,
  spec: PixelPollSpec,
): Promise<PollVerdict> {
  const { element, timeoutMs, pollMs, unchecked, measure, frames, handsOn } = spec;
  let before: Shot | undefined;
  let reads = 0;
  const round = async (
    look: Look,
    memory: PixelPollMemory,
    deadline: number,
    finding: Withdraw<PixelMiss>,
    handed?: StillFrame,
  ): Promise<RoundVerdict<PixelMiss> | undefined> => {
    const { tree } = look;
    const found = findBySpec(tree, element);
    if (found.length === 0) {
      memory.forgetRect();
      return undefined;
    }
    const { rect } = found[0];
    const previous = memory.foundAt(rect);
    if (memory.outOfTime(deadline)) return undefined;
    // The screen the standing was judged on: the sampler must ask the region of the same one.
    let screen: UsableScreen | undefined;
    const judgedOn = (s: UsableScreen): void => {
      screen = s;
    };
    // At most one capture a round, taken on first need.
    let captured: Promise<TreeFrame> | undefined;
    const capture = (): Promise<TreeFrame> => (captured ??= handed !== undefined ? Promise.resolve(handed) : captureFrame(adapter, { tree, deadline, region: rect }));
    let content: readonly OwnContent[] = [];
    const eyes: OrderEyes = {
      order: async (question) => {
        const seen = await orderOnCapture(question, memory.keptOrder(tree), capture);
        content = ownContent(seen);
        return seen;
      },
    };
    const over = await overElement(adapter, look, found[0], { ...(spec.reads !== undefined && { reads: spec.reads }), glyphs: spec.glyphs === true, judgedOn, eyes });
    if (over !== undefined) return memory.coveredMiss(over);
    finding.withdraw((miss) => miss.covered === true);
    let frame: TreeFrame;
    try {
      frame = await capture();
    } catch (e) {
      return { pass: false, detail: screenshotFailed(errorHeadline(e), unchecked), final: true };
    }
    if (frame.stability !== 'settled') return pixelRound(memory.unsettled(frame));
    // The crop sits at the tree's rect: measure it only where two consecutive reads agree.
    if (frame.settledOver === 'region' && (previous === undefined || !sameRect(previous, rect))) return pixelRound(memory.unconfirmed(previous, rect));
    const { shot, measured } = frame;
    if (measured.error !== undefined) return pixelRound({ pass: false, detail: failClosed(measured.error, unchecked) });
    const region = look.scene.pixelRegion(found[0], screen);
    const blends = spec.glyphs === true ? undefined : blendsUntold(look, found[0], measured, region);
    if (blends !== undefined) return pixelRound({ pass: false, detail: failClosed(blends, unchecked) });
    const verdict = pixelRound(namingContent(await measure({ rect: region, shot, measured }), content));
    if (verdict?.pass === true && handed === undefined && frame.settledOver === 'screen') {
      const proven = reads === 1 && frame.captures === 2 && before?.equals(shot) === true;
      frames.keep({ ...frame, settledOver: frame.settledOver }, proven ? look : undefined);
    }
    return verdict;
  };
  const passOn = async ({ look, frame }: SharedRound): Promise<PollVerdict | undefined> => {
    try {
      if (!(await sameKeyboard(adapter, look))) return undefined;
      const verdict = await round(look, new PixelPollMemory(unchecked), Infinity, { withdraw: () => {} }, frame);
      return verdict?.pass === true ? { pass: true, detail: verdict.detail } : undefined;
    } catch {
      return undefined;
    }
  };
  const shared = frames.round();
  if (shared !== undefined) {
    const passed = await passOn(shared);
    if (passed !== undefined) return passed;
  }
  // Before the poll's clock starts. A refusal here proves nothing and fails nothing.
  if (handsOn) before = await captureShot(adapter).catch(() => undefined);
  const memory = new PixelPollMemory(unchecked);
  // Set by the observer before every round; this value only satisfies definite assignment.
  let readStarted = monotonicNow();
  return pollVerdicts<PixelMiss>(
    adapter,
    async (tree, { deadline }, finding) => {
      try {
        return await round(lookOn(adapter, tree), memory, deadline, finding);
      } finally {
        memory.roundTook(monotonicNow() - readStarted);
      }
    },
    {
      timeoutMs,
      pollMs,
      observer: {
        read: ({ startedAt }) => {
          readStarted = startedAt;
          reads++;
        },
      },
      missing: (miss) => (memory.wordsNotFound(miss) ? element : undefined),
      timeoutDetail: (last) => memory.timeoutDetail(timeoutMs, last, element),
    },
  );
}
