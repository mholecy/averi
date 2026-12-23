import React, { useRef } from 'react';
import { Dimensions, Pressable, StyleSheet, View, type HostInstance } from 'react-native';
import type { Cell, Lab, Target } from './lab';

// The react-native family's `rn-rtl` (backlog A232), Android only: a target and an opaque panel over or under its
// centre, in a slot View whose `direction` the cell sets itself. React Native hands each View its own direction
// (SurfaceMountingManager#updateLayout), and AOSP sorts a ViewGroup's children for accessibility by THAT group's: from
// the left edge left to right, from the right edge right to left (ViewGroup.ViewLocationHolder). The panel lies 20 dp
// to the RIGHT of its target, so a right-to-left slot lists it first and a left-to-right one last, whatever is drawn on
// top. The slot is kept un-flattened and wider than what it holds, so that it is one run and no dumped edge is cut.
// `left` is physical here: React Native swaps it only when the whole surface is right to left.

/** `under`: the panel is the EARLIER sibling, the target drawn over it; else the later one, a cover. */
const PAIRS: Record<string, { direction: 'ltr' | 'rtl'; under?: true }> = {
  K: { direction: 'rtl' },
  N: { direction: 'rtl', under: true },
  C: { direction: 'ltr' },
};

export const RTL = 'rn-rtl';
const WIDTH = 300;
const HEIGHT = 64;
/** How far the slot reaches past its target on each side. */
const AROUND = { x: 36, y: 20 };
const PANEL = { left: 20, top: -10, width: WIDTH, height: 52 };

/** Reports a view's frame on the screen once it is laid out. */
function useFrame(lab: Lab, tag: string) {
  const ref = useRef<HostInstance>(null);
  const onLayout = () => ref.current?.measureInWindow((x, y, width, height) => lab.frame(tag, { x, y, width, height }));
  return { ref, onLayout };
}

export function RtlScreen({ cell, lab }: { cell: Cell; lab: Lab }) {
  return (
    <View style={styles.screen}>
      {cell.targets.map((t) => (
        <Pair key={t.tag} cell={cell} target={t} lab={lab} />
      ))}
    </View>
  );
}

function Pair({ cell, target, lab }: { cell: Cell; target: Target; lab: Lab }) {
  const id = `lab.${cell.id}.${target.tag}`;
  const own = useFrame(lab, target.tag);
  const { direction, under } = PAIRS[target.tag];
  const name = under === true ? 'under' : 'cover';
  const panelFrame = useFrame(lab, `${target.tag}.${name}`);
  const panel = <View testID={`${id}.${name}`} ref={panelFrame.ref} onLayout={panelFrame.onLayout} style={styles.panel} />;
  const left = (Dimensions.get('screen').width - WIDTH) / 2 - AROUND.x;
  const top = 142 + 180 * target.slot - HEIGHT / 2 - AROUND.y;
  return (
    <View testID={`${id}.slot`} collapsable={false} style={[styles.slot, { direction, left, top }]}>
      {under === true && panel}
      <Pressable testID={id} ref={own.ref} onLayout={own.onLayout} style={[styles.target, { backgroundColor: target.color }]} onPress={() => lab.event('tap', target.tag)} />
      {under !== true && panel}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FFFFFF' },
  slot: { position: 'absolute', width: WIDTH + 2 * AROUND.x, height: HEIGHT + 2 * AROUND.y },
  target: { position: 'absolute', left: AROUND.x, top: AROUND.y, width: WIDTH, height: HEIGHT },
  panel: { position: 'absolute', left: AROUND.x + PANEL.left, top: AROUND.y + PANEL.top, width: PANEL.width, height: PANEL.height, backgroundColor: '#263238' },
});
