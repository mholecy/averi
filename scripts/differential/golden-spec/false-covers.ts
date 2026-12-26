import type { Platform, SourceKind } from '../corpus.js';
import type { CellTruth, Rect, TargetTruth } from '../../truth/schema.js';
import { openRows } from './base.js';
import type { TargetContract } from '../../truth/target-contract.js';
import { dismissRow } from './rows.js';
import { classed, type Expectation } from './judges.js';

/** What the assert samples of a text is its glyphs on the control, not one colour: the colour is not asked. */
export function ownPartsRows(platform: Platform, t: TargetTruth, c: Pick<TargetContract, 'tap' | 'stop'>, nodes: readonly Rect[] = []): Expectation[] {
  return openRows(platform, t, c, nodes).filter((e) => e.verb !== 'colour');
}

export function dismissalOf(truth: CellTruth): NonNullable<NonNullable<CellTruth['form']>['title']> | undefined {
  const title = truth.form?.title;
  const list = truth.config?.ios?.keyboardDismiss;
  if (title === undefined || !title.reached || !Array.isArray(list)) return undefined;
  const taps = list.some((d: unknown) => (d as { tap?: { id?: unknown } } | null)?.tap?.id === title.id);
  return taps ? title : undefined;
}

/** WDA only: the keyboardDismiss list is inert under idb, which marks no node as the keyboard. */
export function dismissRows(platform: Platform, truth: CellTruth, source: SourceKind): { rows: (Expectation & { target: string })[]; replaces: Set<string> } {
  const title = dismissalOf(truth);
  const keyboard = truth.form?.keyboard?.frame;
  const under = source === 'wda' && title !== undefined ? (truth.form?.controls ?? []).filter((c) => c.kind === 'field' && c.situation === 'under-keyboard') : [];
  if (under.length > 0 && keyboard === undefined) throw new Error(`${truth.cell}: ${under.map((c) => c.tag).join(', ')} under the keyboard, but the truth holds no keyboard frame — R-dismiss cannot judge "nothing else tapped"`);
  return {
    rows: under.map((c) => classed(dismissRow(platform, c, { label: `id:"${title!.id}"`, frame: title!.frame }, keyboard))),
    replaces: new Set(under.map((c) => c.tag)),
  };
}
