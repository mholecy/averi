import type { DeviceAdapter, UiNode } from '../adapters/types.js';
import { readKeyboard, type KeyboardReading } from './keyboard-cover.js';
import { keyboardPosition, type KeyboardPosition } from './keyboard-position.js';
import type { SeenOrder } from './seen-order.js';
import { sceneOf, type Scene } from './standing.js';

export interface Look<R extends LookReading = KeyboardReading> {
  readonly tree: UiNode;
  readonly reading: R;
  readonly scene: Scene;
  readonly keyboard: KeyboardPosition;
}

export type LookReading = Pick<KeyboardReading, 'ofKeyboard'> & Partial<Pick<KeyboardReading, 'cover' | 'corroborated'>>;

export function lookAt<R extends LookReading>(tree: UiNode, reading: R): Look<R> {
  return lookOf(tree, reading, undefined);
}

export function lookTold<R extends LookReading>(look: Pick<Look<R>, 'tree' | 'reading'>, seen: SeenOrder): Look<R> {
  return lookOf(look.tree, look.reading, seen);
}

function lookOf<R extends LookReading>(tree: UiNode, reading: R, seen: SeenOrder | undefined): Look<R> {
  let scene: Scene | undefined;
  let keyboard: KeyboardPosition | undefined;
  const look: Look<R> = {
    tree,
    reading,
    get scene() {
      return (scene ??= sceneOf(tree, seen));
    },
    get keyboard() {
      return (keyboard ??= keyboardPosition(look.scene.order, reading));
    },
  };
  return look;
}

export function lookOn(adapter: Pick<DeviceAdapter, 'keyboard' | 'keyboardAdvice'>, tree: UiNode): Look {
  return lookAt(tree, readKeyboard(adapter, tree));
}
