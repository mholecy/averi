import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View, type HostInstance, type ScrollViewInstance } from 'react-native';
import type { Cell, Lab } from './lab';

// The react-native family's cells that hold no target and ask one question of the iOS trees
// (fixtures/apps/cells/react-native.json, `platforms: ["ios"]`), the twins of fixtures/apps/ios/AveriLab/Measured.swift,
// read by scripts/truth/measure-ios.ts in the owner's run:
// - `rn-bare-rows` (backlog A188): a ScrollView of coloured Views that name nothing, its clip reported as `list`.
// - `rn-secure` (backlog A192): secure TextInputs told apart by their placeholder — a word, four bullets, none.

const BARE_ROWS = 'rn-bare-rows';
const SECURE = 'rn-secure';
const ROWS = Array.from({ length: 24 }, (_, i) => `hsl(${(i % 12) * 30}, 70%, 85%)`);
const PLACEHOLDERS: Record<string, string | undefined> = { 'rn-word': 'Password', 'rn-dots': '••••', 'rn-none': undefined };

export const isMeasured = (cell: Cell) => cell.id === BARE_ROWS || cell.id === SECURE;
/** The fields of a measured cell, by their tags. */
export const measuredFields = (cell: Cell): string[] => (cell.id === SECURE ? Object.keys(PLACEHOLDERS) : []);

export function MeasuredScreen({ cell, lab }: { cell: Cell; lab: Lab }) {
  const list = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    const settle = setTimeout(() => lab.settled(), 800);
    return () => clearTimeout(settle);
  }, [lab]);
  if (cell.id === SECURE) {
    return (
      <View style={styles.screen}>
        {Object.entries(PLACEHOLDERS).map(([tag, placeholder]) => (
          <SecureInput key={tag} cell={cell} tag={tag} placeholder={placeholder} lab={lab} />
        ))}
      </View>
    );
  }
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Bare rows</Text>
      <ScrollView
        ref={list}
        style={styles.list}
        onLayout={() => list.current?.getNativeScrollRef()?.measureInWindow((x, y, width, height) => lab.scrollView('list', { x, y, width, height }))}
      >
        {ROWS.map((backgroundColor, i) => (
          <View key={i} style={[styles.row, { backgroundColor }]} />
        ))}
      </ScrollView>
    </View>
  );
}

function SecureInput({ cell, tag, placeholder, lab }: { cell: Cell; tag: string; placeholder?: string; lab: Lab }) {
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const ref = useRef<HostInstance>(null);
  useEffect(() => lab.field(tag, value, focused), [lab, tag, value, focused]);
  return (
    <View ref={ref} style={styles.field} onLayout={() => ref.current?.measureInWindow((x, y, width, height) => lab.frame(tag, { x, y, width, height }))}>
      <TextInput
        testID={`lab.${cell.id}.${tag}`}
        style={styles.input}
        secureTextEntry
        placeholder={placeholder}
        value={value}
        onChangeText={setValue}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FFFFFF', paddingTop: 80 },
  title: { fontSize: 17, textAlign: 'center', padding: 12 },
  list: { flex: 1 },
  row: { height: 88, marginHorizontal: 16, marginBottom: 8, borderRadius: 12 },
  field: { height: 44, marginHorizontal: 16, marginBottom: 12, borderRadius: 8, borderWidth: 1, borderColor: '#B0BEC5' },
  input: { flex: 1, paddingHorizontal: 12, fontSize: 15, color: '#1F2933' },
});
