import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FLAT = 'tap-catcher-beneath-flat';
export const IOS_TRUTH = fileURLToPath(new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url));

export interface RawWda {
  type: string;
  frame?: string;
  isVisible?: string;
  rawIdentifier?: string | null;
  children?: RawWda[];
}
export interface RawIdb {
  type: string;
  frame: { x: number; y: number; width: number; height: number };
  AXUniqueId?: string | null;
}

const asFlat = (cell: string, text: string): string => text.replaceAll(`lab.${cell}.`, `lab.${FLAT}.`);
const CARD = new Set([`lab.${FLAT}.K`, `lab.${FLAT}.W`]);

const withoutCard = (n: RawWda): RawWda =>
  n.children === undefined ? n : { ...n, children: n.children.filter((c) => !CARD.has(c.rawIdentifier ?? '')).map(withoutCard) };

export async function predictedWda(): Promise<{ value: RawWda }> {
  const raw = JSON.parse(asFlat('blur-menu', await readFile(join(IOS_TRUTH, 'blur-menu.wda.json'), 'utf8'))) as { value: RawWda };
  return { value: withoutCard(raw.value) };
}

export async function predictedIdb(): Promise<RawIdb[]> {
  return JSON.parse(asFlat('tap-catcher-beneath', await readFile(join(IOS_TRUTH, 'tap-catcher-beneath.idb.json'), 'utf8'))) as RawIdb[];
}

export const wdaListing = (n: RawWda, depth = 0): string[] => [
  `${depth} ${n.type} ${n.frame} vis=${n.isVisible} id=${n.rawIdentifier}`,
  ...(n.children ?? []).flatMap((c) => wdaListing(c, depth + 1)),
];

export const idbListing = (list: readonly RawIdb[]): string[] =>
  list.map(({ type, frame: f, AXUniqueId }) => `${type} ${f.x},${f.y} ${f.width}x${f.height} id=${AXUniqueId}`);
