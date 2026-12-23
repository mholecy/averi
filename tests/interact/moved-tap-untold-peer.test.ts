import { describe, expect, it } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { judgeTap } from '../../src/interact/tap-judgement.js';
import type { OrderEyes } from '../../src/ui-tree/eyes.js';
import { containsPoint } from '../../src/ui-tree/geometry.js';
import { lookAt } from '../../src/ui-tree/look.js';
import { parseDump } from '../helpers/android-dumps.js';

/**
 * Backlog A235: a tap moved off a cover of untold order must not land on another touchable sibling. SYNTHETIC, a
 * classic run in AOSP's location order: X holds T's centre, and B, a clickable ViewGroup (a React Native Pressable with
 * no role), lies whole in T clear of its centre.
 */
const RUN = `<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.view.ViewGroup" resource-id="run" bounds="[0,200][1080,1200]">
      <node class="android.view.ViewGroup" clickable="true" resource-id="X" bounds="[120,550][570,610]"/>
      <node class="android.view.ViewGroup" clickable="true" resource-id="T" bounds="[270,450][720,710]"/>
      <node class="android.view.ViewGroup" clickable="true" resource-id="B" bounds="[320,450][720,560]"/>
    </node>
  </node>
</hierarchy>`;
const byId = (t: UiNode, id: string): UiNode => [...everyNode(t)].find((n) => n.identifier === id)!;
const cannotTell: OrderEyes = { order: async ({ pairs }) => pairs.map(({ peer }) => ({ peer, as: 'order', seen: 'untold', why: 'the two look alike' })) };

describe('a tap moved off a cover of untold order keeps clear of a touchable sibling lying in the target', () => {
  it('the parser marks the run as listed in reading order', () => {
    expect(byId(parseDump(RUN), 'run').readingOrder).toBe(true);
  });

  it.each([
    ['no eyes', undefined],
    ['eyes that cannot tell', cannotTell],
  ])('%s: T is not tapped on B', async (_, eyes) => {
    const tree = parseDump(RUN);
    const judge = await judgeTap({ viewport: async () => ({ width: 1080, height: 2220 }) }, { id: 'T' }, { node: byId(tree, 'T'), look: lookAt(tree, { ofKeyboard: () => false, remedy: { dismissal: 'none' } } as never) }, undefined, eyes && { eyes });
    const { point } = await judge.aim();
    expect({ point, onB: containsPoint(byId(tree, 'B').rect, point) }).toMatchObject({ onB: false });
  });
});
