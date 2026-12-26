import type { DeviceAdapter } from '../adapters/types.js';
import { readAdviceLine } from '../ui-tree/miss.js';
import { errorHeadline } from '../util/error-message.js';
import { resultText, type AssertResult } from '../verify/assert.js';
import { captureFrame, unsettledNote, type Frame } from '../verify/capture.js';

/**
 * A failed final capture must not discard the trace and results of a run that took minutes, so it becomes a line.
 * `png()` is started here to encode beside whatever comes next; whoever awaits it meets its failure.
 */
export type FinalFrame = { frame: Frame; failed?: undefined } | { frame?: undefined; failed: string };

export async function finalFrame(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'uiTree' | 'viewport'>,
  { readTree = false, left }: { readTree?: boolean; left?: Frame } = {},
): Promise<FinalFrame> {
  try {
    const frame = left ?? (await captureFrame(adapter, { readTree }));
    frame.shot.png().catch(() => undefined);
    return { frame };
  } catch (e) {
    return { failed: errorHeadline(e) };
  }
}

const screenshotFailedLine = (failed: string): string => `⚠ screenshot: ${failed} — no image is returned`;

const frameNote = (final: FinalFrame): string | undefined =>
  final.frame === undefined ? screenshotFailedLine(final.failed) : unsettledNote(final.frame);

const formatAsserts = (results: AssertResult[], trace: string): string => {
  const advice = new Set(results.map((r) => r.readAdvice).filter((a): a is string => a !== undefined).map(readAdviceLine));
  const unsaid = [...advice].filter((line) => !trace.split('\n').includes(line));
  return [...results.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${resultText(r)}`), ...unsaid].join('\n');
};

const assertSummary = (results: AssertResult[]): string => {
  const failed = results.filter((r) => !r.pass).length;
  return failed === 0
    ? `All ${results.length} asserts passed`
    : `${failed}/${results.length} asserts FAILED`;
};

interface Leg {
  head?: string;
  trace?: string;
  /** Undefined takes no line; an empty list still prints its verdict. */
  asserts?: AssertResult[];
  final?: FinalFrame;
  health: string;
}

export function legText({ head, trace, asserts, final, health }: Leg): string {
  const assertBlock = asserts === undefined ? undefined : `${assertSummary(asserts)}\n${formatAsserts(asserts, trace ?? '')}`;
  const note = final === undefined ? undefined : frameNote(final);
  const parts = [head, trace, assertBlock, note, health];
  return parts.filter((p): p is string => p !== undefined && p !== '').join('\n');
}
