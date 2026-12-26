import type { GoldenCheck, GoldenJson } from '../differential/golden.js';

/** This checkout as it is on disk, not its HEAD. */
export const WORKING_TREE = 'working tree';

export const keyOf = (c: Pick<GoldenCheck, 'recording' | 'target' | 'verb'>) => `${c.recording} ${c.target} ${c.verb}`;
export const captureOf = (key: string) => key.slice(0, key.indexOf(' '));
export const isOpenCell = (recording: string) => /\/open\.[^/]+$/.test(recording);

export type SideRun = { checks: Map<string, GoldenCheck> } | { error: string };

/**
 * A miswired side still prints JSON, every reply an error that a row expecting a refusal would accept: hence the
 * canary.
 */
export function sideRunOf(json: GoldenJson): SideRun {
  const checks = json.results.flatMap((r) => r.checks);
  const faults = checks.flatMap((c) => (c.faults ?? []).map((f) => `${keyOf(c)}: ${f}`));
  const open = checks.filter((c) => isOpenCell(c.recording));
  if (open.length === 0) faults.push('the open cell was not replayed');
  faults.push(...open.filter((c) => c.mismatch !== undefined).map((c) => `${keyOf(c)} (open cell) red: ${c.mismatch}`));
  const count = `${faults.length} fault${faults.length === 1 ? '' : 's'}`;
  if (faults.length > 0) return { error: `canary: ${count}; first ${faults[0].slice(0, 300)}` };
  return { checks: new Map(checks.map((c) => [keyOf(c), c])) };
}
