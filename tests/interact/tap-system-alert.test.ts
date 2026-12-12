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

// D57 (ADR 0032's D57 amendment): the alert replies advise `tap text:"<label>"` first, so the real tapElement — the
// MCP `tap` tool's selector path, with its `ambiguous` option `'refuse'` — is pinned over the captured "Open in
// “AveriLab”?" trees (batch-5 D49A: idb over SpringBoard, WDA over SpringBoard, WDA with Contacts beneath). No tap code
// is D57's: idb lists the alert alone, and on WDA the alert is the marked top layer, so each label resolves to the
// alert's own Button at its centre (batch-7 B observed the same on a device in 8 cases, one run each). A minimal tap
// adapter, since the fake's tap needs an id.

const json = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
// WDA's captures kept raw, not ios-lab.ts's parsed WDA_ALERT: each read parses its own tree, so the injection below
// never reaches another read's nodes.
const WDA_SB = await json('wda-capture-springboard-open-in-alert.json');
const WDA_CT = ((await json('wda-capture-contacts-open-in-alert.json')) as { value: unknown }).value;

/** Each source's tree of the alert, parsed afresh on every read (idb's elements are ios-lab.ts's IDB_ALERT). */
const TREES: Record<string, () => UiNode> = {
  'idb over SpringBoard': () => parseIdbDescribeAll(IDB_ALERT),
  'WDA over SpringBoard': () => parseWdaSourceValue(WDA_SB),
  'WDA over Contacts': () => parseWdaSourceValue(WDA_CT),
};

/** The lab simulator's screen (iPhone 17, iOS 27.0), as the captures were read. */
const SCREEN = { width: 402, height: 874 };

/** A tap adapter over a static tree: every read is `read()`, every tap recorded, no keyboard. */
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

/** Its `ambiguous` option `'refuse'`, as the MCP tap passes it (mcp/tools.ts), with a short timeout and cadence. */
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

  // T4: idb over Contacts (D57ct, batch-7 B, main a6410f64): idb-ui-snapshot-contacts-open-in-alert.json is averi's own
  // ui_snapshot reply with the alert raised over Contacts, read just before the tap. idb lists the alert alone whatever
  // is beneath: the reply is the parse of the SpringBoard capture's elements (IDB_ALERT, batch-5 E2), byte for byte
  // (batch-6 A E3's raw list over Contacts holds the same kept fields too). The tap replied `Tapped text:"Cancel"` at
  // (127, 474), and two clean reads (Contacts, 18 elements) by 1.2 s.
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
    // Both matches named, one line each: the one behind and the alert's own.
    const named = (refusal as Error).message.split('\n').filter((l) => l.trim() === 'button id=null label="Cancel"');
    expect((refusal as Error).message).toMatch(/^Selector matches 2 elements: text:"Cancel"\n/);
    expect(named).toHaveLength(2);
    expect(taps).toEqual([]);
  });
});
