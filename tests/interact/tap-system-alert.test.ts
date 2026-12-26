import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { iosStatusBand } from '../../src/adapters/ios-screen-bands.js';
import type { UiNode } from '../../src/adapters/types.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { AmbiguityRefusal } from '../../src/interact/resolve.js';
import { tapElement, type TapAdapter } from '../../src/interact/tap.js';
import { OffScreenRefusal } from '../../src/interact/tap-judgement.js';
import { IDB_ALERT } from '../helpers/ios-lab.js';
import { NO_EYES } from '../helpers/eyes.js';

const json = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
// Kept raw: each read parses its own tree, so an injection never reaches another read's nodes.
const WDA_SB = await json('wda-capture-springboard-open-in-alert.json');
const WDA_CT = ((await json('wda-capture-contacts-open-in-alert.json')) as { value: unknown }).value;

const TREES: Record<string, () => UiNode> = {
  'idb over SpringBoard': () => parseIdbDescribeAll(IDB_ALERT),
  'WDA over SpringBoard': () => parseWdaSourceValue(WDA_SB),
  'WDA over Contacts': () => parseWdaSourceValue(WDA_CT),
};

const SCREEN = { width: 402, height: 874 };

function alertDevice(read: () => UiNode) {
  const taps: string[] = [];
  const adapter: TapAdapter = {
    uiTree: async () => read(),
    tap: async (x, y) => void taps.push(`${x},${y}`),
    swipe: async () => undefined,
    keyboard: undefined,
    keyboardAdvice: 'tap outside the field',
    pressKey: async () => undefined,
    viewport: async () => ({ ...SCREEN, statusBand: iosStatusBand(SCREEN) }),
    settleCadenceMs: undefined,
  };
  return { adapter, taps };
}

const OPTS = { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 300, pollMs: 1 } as const;

describe("tap text:\"<label>\" over iOS's system alert — the alert's own Button, at its centre (D57)", () => {
  for (const [source, read] of Object.entries(TREES)) {
    it(`${source}: text:"Cancel" taps (127, 474), text:"Open" taps (275, 474), once each, with no note`, async () => {
      for (const [label, at] of [
        ['Cancel', '127,474'],
        ['Open', '275,474'],
      ]) {
        const { adapter, taps } = alertDevice(read);
        expect(await tapElement(adapter, `text:"${label}"`, OPTS)).toEqual({});
        expect(taps).toEqual([at]);
      }
    });
  }

  it('idb over Contacts (batch-7 B D57ct\'s real snapshot): the SpringBoard capture\'s parse; text:"Cancel" taps (127, 474) once', async () => {
    const reply = await readFile(new URL('../fixtures/idb-ui-snapshot-contacts-open-in-alert.json', import.meta.url), 'utf8');
    expect(JSON.stringify(parseIdbDescribeAll(IDB_ALERT), null, 2)).toBe(reply);
    const { adapter, taps } = alertDevice(() => JSON.parse(reply) as UiNode);
    expect(await tapElement(adapter, 'text:"Cancel"', OPTS)).toEqual({});
    expect(taps).toEqual(['127,474']);
  });

  it('WDA over Contacts: the hidden breadcrumb "Return to AveriLab" is refused, the alert named', async () => {
    const { adapter, taps } = alertDevice(TREES['WDA over Contacts']);
    const refused = tapElement(adapter, 'text:"Return to AveriLab"', OPTS);
    await expect(refused).rejects.toThrow(OffScreenRefusal);
    await expect(refused).rejects.toThrow(
      /an alert is presented over it \("Open in “AveriLab”\?"\) — close it first; nothing was tapped/,
    );
    expect(taps).toEqual([]);
  });

  it('a second, hidden "Cancel" Button outside the alert: refused as ambiguous, both named', async () => {
    const { adapter, taps } = alertDevice(() => {
      const tree = TREES['WDA over Contacts']();
      const behind: UiNode = {
        role: 'button',
        label: 'Cancel',
        identifier: null,
        value: null,
        rect: { x: 10, y: 600, width: 80, height: 40 },
        children: [],
        hidden: true,
      };
      return { ...tree, children: [behind, ...tree.children] };
    });
    const refusal = await tapElement(adapter, 'text:"Cancel"', OPTS).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refusal).toBeInstanceOf(AmbiguityRefusal);
    const named = (refusal as Error).message.split('\n').filter((l) => l.trim() === 'button id=null label="Cancel"');
    expect((refusal as Error).message).toMatch(/^Selector matches 2 elements: text:"Cancel"\n/);
    expect(named).toHaveLength(2);
    expect(taps).toEqual([]);
  });
});
