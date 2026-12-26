import { resolveClearOfKeyboard, type GuardOptions } from './keyboard.js';
import type { KeyboardAdapter, TapSaid } from './keyboard-model.js';
import type { Target } from './resolve.js';
import type { LandsOn } from './tap-judgement.js';

export type TapAdapter = KeyboardAdapter;

export type TapOptions = GuardOptions;

/** docs/adr/0042 */
export const DISABLED_TAP = 'The tree marks the target disabled, the tap may do nothing; read again before relying on it.';

export interface Tapped extends TapSaid {
  note?: string;
  landsOn?: LandsOn;
  disabled?: true;
}

export type TapMarks = Pick<Tapped, 'note' | 'moved' | 'landsOn' | 'disabled'>;

export async function tapElement(adapter: TapAdapter, target: Target, opts: TapOptions): Promise<Tapped> {
  const { note, keyboardHidden, point, moved, liesOn, landsOn, node } = await resolveClearOfKeyboard(adapter, target, opts);
  await adapter.tap(point.x, point.y);
  return { note, keyboardHidden, moved, liesOn, landsOn, disabled: node.disabled };
}
