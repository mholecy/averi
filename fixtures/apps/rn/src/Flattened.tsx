import React, { useRef } from 'react';
import { Dimensions, Platform, Pressable, ScrollView, StyleSheet, Text, View, type GestureResponderEvent, type HostInstance } from 'react-native';
import type { Cell, Lab, Target } from './lab';
import { useFrame } from './slot';

// The react-native family's `rn-wrapper` and `rn-row` (backlog A230; docs/bugs/2026-12-20-android-scroll-until-counts-
// the-targets-own-wrapper-or-content-listed-beside-it-as-covering-it.md): a target inside its own `testID` wrapper, and
// a `testID` row holding its own title and link. Why React Native lists the children beside such a View, and a pixel past
// it: docs/adr/0015-flat-list-reading-order-break.md, its A230 amendment. A touch handler ends that, so nothing here may
// put one on a row or a wrapper: a row's `tap` is logged by the ScrollView, from the touch's target. HALF is a length of
// half a pixel over a whole one at the lab emulator's 2.75 px per dp (2 dp: 5.5 px).

const HALF = 2;
const STEP = 84;
const TOP = 56;
/** The rows' panel starts here, as a bottom sheet's scroll body does. */
const PANEL_TOP = 48;
/**
 * How far rn-row's rows start below their place. iOS fades a scroll view's content out under the status bar (its
 * scroll-edge effect), some 62 pt down on the lab's iPhone 17: a row there does not show its own colour, which the
 * capture asks of it (scripts/truth/schema.ts#DRAWN).
 */
const ROWS_DOWN = Platform.OS === 'ios' ? 24 : 0;
const WIDTH = 340;
const INK = '#1F2933';

interface Wrapper {
  /** The variant's top past its place, and the wrapper's top padding (the report's: 24). */
  shift?: number;
  padding?: number;
  /** The intermediate root's top margin (the report's: -20). */
  margin?: number;
  /** Further nested Views, each with a top padding of half a pixel. */
  levels?: number;
  label?: string;
  accessible?: boolean;
  collapsable?: false;
  /** The header draws no box of its own, its title in ink: a transparent header on the screen's white. */
  bare?: true;
}

/** rn-wrapper's variants, by tag. K, V and I, the controls, are no wrappers: see `COVERS`. */
const WRAPPERS: Record<string, Wrapper> = {
  P: {},
  H: { shift: HALF, padding: 26 },
  L: { shift: HALF, padding: 26, label: 'Notes' },
  A: { shift: HALF, padding: 26, label: 'Notes', accessible: true },
  N: { shift: HALF, padding: 26, collapsable: false },
  D: { shift: HALF, padding: 26, levels: 3 },
  O: { margin: -28 },
  B: { shift: HALF, padding: 26, bare: true },
};

/**
 * rn-wrapper's controls, by tag: the header under a real cover (`CoverTwin`) — K opaque in a colour of its own; V a
 * white scrim the header shows through; I the screen's own white with a round icon in its background image: a View for it
 * would be listed (uiautomator lists the ones accessibility skips too).
 */
const COVERS: Record<string, { color: string; icon?: string }> = {
  K: { color: '#263238' },
  V: { color: 'rgba(255,255,255,0.6)' },
  I: { color: '#FFFFFF', icon: `radial-gradient(circle 8px at center, ${INK} 100%, #FFFFFF 100%)` },
};

/** Three targets in one slot, a third of its width each: how far from its left edge. */
const THIRDS: Record<string, number> = { B: 0, V: 117, I: 234 };
const THIRD_WIDTH = 106;

interface Row {
  shift?: number;
  height: number;
  /** The row as wide as its title and link, not its place: what lies on it is over the row's centre only in K. */
  narrow?: true;
  /** The link's own box: its height, its margins past the row, its text's line box. */
  link?: { height?: number; marginVertical?: number; lineHeight?: number };
  /** The link stretched to the row's bottom inside a plain View with half a pixel of top padding. */
  inset?: true;
  label?: string;
  collapsable?: false;
  /** A control: the link is no child of the row but its LATER sibling, opaque, laid at `left` over it. */
  cover?: { left: number; width: number; padding?: number; color: string };
  /** The row's left edge past its place's: two controls share one slot. */
  left?: number;
  /** The row on a panel of its own colour, so that nothing beside it differs from it. */
  onItsColour?: true;
}

/** A cover in its row's own colour. */
const ROW_COLOUR = 'the row';

/**
 * rn-row's variants, by tag. K, S and M are the controls, a real cover each: K white over the row's centre; S beside
 * the centre in the row's own colour; M as S, the screen around it that colour too.
 */
const ROWS: Record<string, Row> = {
  P: { height: 44 },
  H: { height: 46, shift: HALF, inset: true },
  T: { height: 32, link: { height: 44, marginVertical: -6 } },
  B: { height: 24, link: { lineHeight: 32, marginVertical: -4 } },
  W: { height: 32, narrow: true, link: { height: 44, marginVertical: -6 } },
  L: { height: 32, link: { height: 44, marginVertical: -6 }, label: 'Zrušiť filter' },
  N: { height: 32, link: { height: 44, marginVertical: -6 }, collapsable: false },
  K: { height: 32, narrow: true, link: { height: 44, marginVertical: -6 }, cover: { left: 8, width: 144, padding: 12, color: '#FFFFFF' } },
  S: { height: 32, narrow: true, link: { height: 44, marginVertical: -6 }, cover: { left: 88, width: 68, color: ROW_COLOUR } },
  M: { height: 32, narrow: true, link: { height: 44, marginVertical: -6 }, cover: { left: 88, width: 68, color: ROW_COLOUR }, left: 180, onItsColour: true },
};

export const FLATTENED = ['rn-wrapper', 'rn-row'];

type Rows = Map<string, HostInstance>;

export function FlattenedScreen({ cell, lab }: { cell: Cell; lab: Lab }) {
  const rows = useRef<Rows>(new Map()).current;
  const isRows = cell.id === 'rn-row';
  const top = isRows ? TOP - PANEL_TOP + ROWS_DOWN : TOP;
  // A touch that ends on a row, or on what the row holds in the JSX, is the row's `tap`; one on a cover is nobody's.
  const onTouchEnd = (e: GestureResponderEvent) => {
    for (const [tag, row] of rows) if ((row as unknown as { contains(node: unknown): boolean }).contains(e.target)) lab.event('tap', tag);
  };
  return (
    <View style={styles.screen}>
      <ScrollView testID={`lab.${cell.id}.list`} style={isRows ? styles.panel : styles.list} onTouchEnd={onTouchEnd}>
        <View style={{ height: TOP + (isRows ? ROWS_DOWN : 0) + STEP * (1 + Math.max(...cell.targets.map((t) => t.slot))) }}>
          {cell.targets.map((t) => (
            <View key={t.tag} style={[styles.place, { left: (Dimensions.get('screen').width - WIDTH) / 2, top: top + STEP * t.slot }, !isRows && thirdOf(t.tag)]}>
              {isRows ? <LinkRow cell={cell} target={t} lab={lab} rows={rows} /> : <Wrapped cell={cell} target={t} lab={lab} />}
            </View>
          ))}
        </View>
        {Array.from({ length: 24 }, (_, i) => (
          <Text key={i} style={styles.filler}>{`Filler ${i + 1}`}</Text>
        ))}
      </ScrollView>
    </View>
  );
}

/** Where a target that shares its slot with two more lies in it. */
function thirdOf(tag: string) {
  const at = THIRDS[tag];
  return at === undefined ? undefined : { marginLeft: at, width: THIRD_WIDTH };
}

/** A Pressable header, 44 tall, its text in the target's own colour (the screenshot measures the box's); `bare`: no box, the text in ink. */
function Header({ id, target, lab, bare }: { id: string; target: Target; lab: Lab; bare?: boolean }) {
  const own = useFrame(lab, target.tag);
  return (
    <Pressable testID={id} ref={own.ref} onLayout={own.onLayout} style={[styles.header, bare !== true && { backgroundColor: target.color }]} onPress={() => lab.event('tap', target.tag)}>
      <Text style={[styles.title, { color: bare === true ? INK : target.color }]}>{`Header ${target.tag}`}</Text>
    </Pressable>
  );
}

function Wrapped({ cell, target, lab }: { cell: Cell; target: Target; lab: Lab }) {
  const id = `lab.${cell.id}.${target.tag}`;
  const slot = useFrame(lab, `${target.tag}.slot`);
  const v = WRAPPERS[target.tag];
  if (v === undefined) return <CoverTwin id={id} target={target} lab={lab} />;
  let inner = <Header id={id} target={target} lab={lab} bare={v.bare} />;
  for (let i = 0; i < (v.levels ?? 0); i++) inner = <View style={{ paddingTop: HALF }}>{inner}</View>;
  return (
    <View
      testID={`${id}.slot`}
      ref={slot.ref}
      onLayout={slot.onLayout}
      {...(v.label !== undefined && { accessibilityLabel: v.label })}
      {...(v.accessible !== undefined && { accessible: v.accessible })}
      {...(v.collapsable !== undefined && { collapsable: v.collapsable })}
      style={{ marginTop: v.shift ?? 0, paddingTop: v.padding ?? 24 }}>
      <View style={{ marginTop: v.margin ?? -20 }}>{inner}</View>
    </View>
  );
}

/**
 * A control of rn-wrapper's (`COVERS`): H's two frames, but the `testID` View is a cover, the header's LATER sibling,
 * drawn over it — past it the header shows only the pixel it ends beyond.
 */
function CoverTwin({ id, target, lab }: { id: string; target: Target; lab: Lab }) {
  const cover = useFrame(lab, `${target.tag}.cover`);
  const { color, icon } = COVERS[target.tag];
  return (
    <View style={{ marginTop: HALF, paddingTop: 26 }}>
      <View style={{ marginTop: -20 }}>
        <Header id={id} target={target} lab={lab} />
      </View>
      <View testID={`${id}.cover`} ref={cover.ref} onLayout={cover.onLayout} style={[styles.cover, { backgroundColor: color, backgroundImage: icon }]} />
    </View>
  );
}

function LinkRow({ cell, target, lab, rows }: { cell: Cell; target: Target; lab: Lab; rows: Rows }) {
  const id = `lab.${cell.id}.${target.tag}`;
  const own = useFrame(lab, target.tag);
  const link = useFrame(lab, `${target.tag}.link`);
  const row = ROWS[target.tag];
  const cover = row.cover;
  const take = (r: HostInstance | null) => {
    own.ref.current = r;
    if (r === null) rows.delete(target.tag);
    else rows.set(target.tag, r);
  };
  const box = row.link ?? {};
  const pressable = (
    <Pressable
      ref={link.ref}
      onLayout={link.onLayout}
      {...(row.label !== undefined && { accessibilityLabel: row.label })}
      style={[
        styles.link,
        { height: box.height, marginVertical: box.marginVertical },
        row.inset === true && styles.fill,
        cover !== undefined && [styles.coverLink, { left: (row.left ?? 0) + cover.left, width: cover.width, paddingHorizontal: cover.padding ?? 0, backgroundColor: cover.color === ROW_COLOUR ? target.color : cover.color }],
      ]}
      onPress={() => lab.event('button', `${target.tag}.link`)}>
      <Text style={[styles.linkText, { lineHeight: box.lineHeight }]}>Zrušiť filter</Text>
    </Pressable>
  );
  return (
    <>
      {row.onItsColour === true && <View style={[styles.panelOfRow, { left: row.left, backgroundColor: target.color }]} />}
      <View
        testID={id}
        ref={take}
        onLayout={own.onLayout}
        {...(row.collapsable !== undefined && { collapsable: row.collapsable })}
        style={[styles.row, { marginTop: row.shift ?? 0, marginLeft: row.left ?? 0, height: row.height, backgroundColor: target.color }, row.narrow === true && styles.narrow]}>
        <Text style={[styles.title, { color: target.color }]}>F</Text>
        {cover === undefined && (row.inset === true ? <View style={styles.inset}>{pressable}</View> : pressable)}
      </View>
      {cover !== undefined && pressable}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FFFFFF' },
  list: { flex: 1 },
  panel: { flex: 1, marginTop: PANEL_TOP, borderTopLeftRadius: 16, borderTopRightRadius: 16, backgroundColor: '#FFFFFF' },
  place: { position: 'absolute', width: WIDTH },
  header: { height: 44, paddingTop: 20 },
  title: { fontSize: 13 },
  cover: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 12, paddingRight: 12 },
  narrow: { width: 160 },
  link: { justifyContent: 'center' },
  inset: { alignSelf: 'stretch', paddingTop: HALF },
  fill: { flex: 1 },
  linkText: { fontSize: 13, color: INK },
  coverLink: { position: 'absolute', top: 0 },
  panelOfRow: { position: 'absolute', top: -16, width: 160, height: 64 },
  filler: { height: 56, paddingHorizontal: 24, fontSize: 15, color: INK },
});
