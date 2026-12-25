import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { tagged } from '../helpers/covers.js';

/**
 * idb lists the SwiftUI control drawn on top FIRST, before the control it lies whole on, though its top is the lower of
 * the two (ADR 0015's A245 amendment). The recording is the lab's nested-controls; its answer.json says which of the two
 * fired at the target's centre.
 */
const DIR = new URL('../../docs/truth/live-records/ios-measure/a245/', import.meta.url);
type Raw = Record<string, unknown> & { AXUniqueId: string | null; frame: { x: number; y: number; width: number; height: number } };
const raw = (): Raw[] => JSON.parse(readFileSync(new URL('nested-controls.idb.json', DIR), 'utf8')) as Raw[];
const answer = JSON.parse(readFileSync(new URL('answer.json', DIR), 'utf8')) as { readings: { tag: string; took: string }[] };
const SCREEN = { x: 0, y: 0, width: 402, height: 874 };

const read = (list: Raw[], tag: string) => {
  const tree = parseIdbDescribeAll(JSON.stringify(list));
  const at = (id: string): UiNode => tree.children.find((n) => n.identifier === `lab.nested-controls.${id}`)!;
  return { target: at(tag), over: at(`${tag}.over`), seen: drawOrder(tree).exposure(at(tag), SCREEN) };
};
const indexOf = (list: Raw[], tag: string): number => list.findIndex((n) => n.AXUniqueId === `lab.nested-controls.${tag}`);

describe("a control idb lists before the one it lies whole on, over its centre, is drawn over it", () => {
  it.each(['swiftui.beside', 'swiftui.handler'])('%s: a cover, its order told, and the tap moved clear of it', (tag) => {
    expect(answer.readings.find((r) => r.tag === tag)?.took).toBe('the control');
    const { target, over, seen } = read(raw(), tag);
    expect(tagged(seen.covers)).toEqual([{ node: over, order: 'drawn', presented: false }]);
    expect(seen.tapAt).toEqual({ point: { x: 101, y: target.rect.y + 32 }, moved: true, piece: { x: 51, y: over.rect.y, width: 100, height: 40 } });
  });

  it('the other way round the control on top is clear: nothing is drawn over it', () => {
    const tree = parseIdbDescribeAll(JSON.stringify(raw()));
    const over = tree.children.find((n) => n.identifier === 'lab.nested-controls.swiftui.beside.over')!;
    expect(drawOrder(tree).exposure(over, SCREEN)).toMatchObject({ covers: [], tapAt: { moved: false } });
  });

  it('nor where it lies in the corner of the control beneath it', () => {
    const list = raw();
    list[indexOf(list, 'swiftui.beside.over')].frame = { x: 60, y: 221, width: 40, height: 20 };
    const tree = parseIdbDescribeAll(JSON.stringify(list));
    const over = tree.children.find((n) => n.identifier === 'lab.nested-controls.swiftui.beside.over')!;
    expect(drawOrder(tree).exposure(over, SCREEN)).toMatchObject({ covers: [], tapAt: { moved: false } });
  });

  it('a control the size of the screen, or one past another container, still covers it: a backdrop, a card', () => {
    const covered = (list: Raw[]) => {
      const tree = parseIdbDescribeAll(JSON.stringify(list));
      const at = (id: string) => tree.children.find((n) => n.identifier === `lab.nested-controls.${id}`)!;
      return drawOrder(tree).exposure(at('swiftui.beside.over'), SCREEN).covers.map((c) => c.node === at('swiftui.beside'));
    };
    const backdrop = raw();
    backdrop[indexOf(backdrop, 'swiftui.beside')].frame = { x: 0, y: 0, width: 402, height: 874 };
    expect(covered(backdrop)).toEqual([true]);
    const past = raw();
    past.splice(indexOf(past, 'swiftui.beside'), 0, { ...past[indexOf(past, 'swiftui.inside')], AXUniqueId: 'elsewhere', AXLabel: 'elsewhere', frame: { x: 51, y: 600, width: 300, height: 64 } });
    expect(covered(past)).toEqual([true]);
  });

  it('one clear of the centre is none: a badge in the corner fails no colour assert', () => {
    const list = raw();
    list[indexOf(list, 'swiftui.beside.over')].frame = { x: 60, y: 221, width: 40, height: 20 };
    expect(read(list, 'swiftui.beside').seen).toMatchObject({ covers: [], tapAt: { moved: false } });
  });

  it('nor is a text or an unnamed frame: neither is told to take a tap', () => {
    for (const over of [{ type: 'StaticText', role: 'AXStaticText' }, { type: 'GenericElement', AXLabel: null, AXUniqueId: null }]) {
      const list = raw();
      Object.assign(list[indexOf(list, 'swiftui.handler.over')], over);
      expect(read(list, 'swiftui.handler').seen.covers).toEqual([]);
    }
  });

  it('nor one in the order of their tops, which tells nothing: level with the target, it may be its own content', () => {
    const list = raw();
    const over = list[indexOf(list, 'swiftui.beside.over')];
    over.frame = { x: 151, y: 209, width: 100, height: 40 };
    expect(read(list, 'swiftui.beside').seen.covers).toEqual([]);
  });
});
