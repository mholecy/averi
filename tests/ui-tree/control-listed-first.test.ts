import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { tapElement } from '../../src/interact/tap.js';
import { tapText } from '../../src/mcp/tool-text.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { tagged } from '../helpers/covers.js';
import { FakeAdapter, FAST } from '../helpers/fake.js';

/**
 * idb lists a SwiftUI control BEFORE the one it lies whole on, though it starts lower (ADR 0015's A245 amendment). The
 * recording is the lab's nested-controls; its answer.json says which of the two fired at the target's centre.
 */
const DIR = new URL('../../docs/truth/live-records/ios-measure/a245/', import.meta.url);
type Raw = Record<string, unknown> & { AXUniqueId: string | null; frame: { x: number; y: number; width: number; height: number } };
const raw = (): Raw[] => JSON.parse(readFileSync(new URL('nested-controls.idb.json', DIR), 'utf8')) as Raw[];
const SCREEN = { x: 0, y: 0, width: 402, height: 874 };
const TARGET = 'swiftui.beside';
const OVER = 'swiftui.beside.over';

const indexOf = (list: Raw[], tag: string): number => list.findIndex((n) => n.AXUniqueId === `lab.nested-controls.${tag}`);
const edited = (tag: string, y: number, rest: Partial<Raw['frame']> = {}): Raw[] => {
  const list = raw();
  const node = list[indexOf(list, tag)];
  node.frame = { ...node.frame, y, ...rest };
  return list;
};
const read = (list: Raw[], tag: string) => {
  const tree = parseIdbDescribeAll(JSON.stringify(list));
  const at = (id: string): UiNode => tree.children.find((n) => n.identifier === `lab.nested-controls.${id}`)!;
  return { at, seen: drawOrder(tree).exposure(at(tag), SCREEN) };
};
const tapped = async (list: Raw[], tag: string) => {
  const fake = new FakeAdapter({ s: parseIdbDescribeAll(JSON.stringify(list)) }, 's');
  fake.viewportSize = { width: 402, height: 874, statusBand: 62 };
  const id = `id:lab.nested-controls.${tag}`;
  const said = await tapElement(fake, id, FAST).then((t) => tapText(id, t), (e: Error) => e.message);
  return { said, points: fake.tapPoints };
};

describe('a control idb lists before the one it lies whole on', () => {
  it('a tap on the one beneath stays at its centre and names the control there, which fired live', async () => {
    const answer = JSON.parse(readFileSync(new URL('answer.json', DIR), 'utf8')) as { readings: { tag: string; took: string }[] };
    expect(answer.readings.find((r) => r.tag === TARGET)?.took).toBe('the control');
    expect(await tapped(raw(), TARGET)).toEqual({
      said: `Tapped id:lab.nested-controls.${TARGET} (its centre (201,241) is on button "${OVER}" (151,221 100x40) inside it, and either may have taken the tap; to press the target itself, tap x/y clear of that)`,
      points: [{ x: 201, y: 241 }],
    });
  });

  it('it is no cover of the one beneath: a scroll stops there and a colour assert reads it, as before', () => {
    expect(read(raw(), TARGET).seen).toMatchObject({ covers: [], shows: 1 });
  });

  it('a tap on the control itself is refused, the order not told: a card hiding it would be listed the same', async () => {
    const { at, seen } = read(raw(), OVER);
    expect(tagged(seen.covers)).toEqual([{ node: at(TARGET), order: 'untold', presented: false }]);
    const { said, points } = await tapped(raw(), OVER);
    expect(points).toEqual([]);
    expect(said).toContain('which is drawn on top is not told');
    expect(said).toContain('tap it by coordinates');
  });

  it('one clear of the centre is not named', () => {
    expect(read(edited(OVER, 221, { x: 60, width: 40, height: 20 }), TARGET).seen).not.toHaveProperty('centreControl');
  });

  it("a control the size of the screen, one past another container's node, or one level with it: drawn over it, as listed", () => {
    const past = raw();
    past.splice(indexOf(past, TARGET), 0, { ...past[indexOf(past, 'swiftui.inside')], AXUniqueId: 'elsewhere', AXLabel: 'elsewhere', frame: { x: 51, y: 600, width: 300, height: 64 } });
    for (const list of [edited(TARGET, 0, { x: 0, width: 402, height: 874 }), past, edited(OVER, 209)]) {
      const { at, seen } = read(list, OVER);
      expect(tagged(seen.covers)).toEqual([{ node: at(TARGET), order: 'drawn', presented: false }]);
      expect(read(list, TARGET).seen).not.toHaveProperty('centreControl');
    }
  });
});
