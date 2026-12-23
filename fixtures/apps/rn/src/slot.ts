import { useRef } from 'react';
import type { HostInstance } from 'react-native';
import type { Lab } from './lab';

// What the react-native family's screens share: a target's slot (Base.swift#Slot) and the frame each view reports.

export const SLOT = { width: 300, height: 64 };
export const slotTop = (slot: number) => 142 + 180 * slot - SLOT.height / 2;

/** Reports a view's frame on the screen once it is laid out (and again whenever its layout changes). */
export function useFrame(lab: Lab, tag: string) {
  const ref = useRef<HostInstance>(null);
  const onLayout = () => ref.current?.measureInWindow((x, y, width, height) => lab.frame(tag, { x, y, width, height }));
  return { ref, onLayout };
}
