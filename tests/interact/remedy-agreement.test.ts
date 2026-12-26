import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { everyNode, type DeviceScreen, type Rect, type UiNode } from '../../src/adapters/types.js';
import type { KeyboardLine } from '../../src/ui-tree/keyboard-position.js';
import { lookAt, lookOn } from '../../src/ui-tree/look.js';
import { noScrollStanding, sceneOf } from '../../src/ui-tree/standing.js';
import { bothPinnedRemedyText, cutPinnedRemedyText, orderRemedyText, presentedRemedy } from '../../src/ui-tree/remedy-text.js';
import type { PairQuestion } from '../../src/ui-tree/eyes.js';
import type { OrderSeen } from '../../src/ui-tree/seen-order.js';
import { judgeOrder } from '../../src/verify/eyes.js';
import { PNG } from 'pngjs';
import type { MarkedLayer } from '../../src/ui-tree/presentation.js';
import type { UsableScreen } from '../../src/ui-tree/usable-screen.js';
import { judgeTap } from '../../src/interact/tap-judgement.js';
import { ElementNotFoundError } from '../../src/interact/resolve.js';
import { overElement } from '../../src/verify/pixel-poll.js';
import { colorSampleRect } from '../../src/verify/color-parity.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { coverOver, failureOf, play, type Row } from '../helpers/rounds.js';
import { stackedLayers } from '../helpers/stacked-layers.js';
import { node } from '../helpers/fake.js';
import { parseDump } from '../helpers/android-dumps.js';

// idb's flat list never reads as presented over another screen, so `idbLine` stands in for its keyboard band.
const { idbLine } = vi.hoisted(() => ({ idbLine: { value: undefined as { y: number; witnessed: boolean } | undefined } }));
vi.mock('../../src/ui-tree/keyboard-position.js', async (orig) => {
  const real = await orig<typeof import('../../src/ui-tree/keyboard-position.js')>();
  return {
    ...real,
    keyboardPosition: (...args: Parameters<typeof real.keyboardPosition>) => {
      const position = real.keyboardPosition(...args);
      return { ...position, readingLine: () => position.readingLine(), owns: (n: UiNode) => position.owns(n), line: (subject?: UiNode, line?: KeyboardLine) => idbLine.value ?? position.line(subject, line) };
    },
  };
});

const IPHONE: DeviceScreen = { width: 402, height: 874, statusBand: 62 };
const BOX: Rect = { x: 0, y: 0, width: 402, height: 874 };
const USABLE: UsableScreen = { box: BOX, boxes: [BOX], oriented: BOX, from: 'device', statusBand: 62 };
const NONE = { dismissal: 'none', advice: 'ADV' } as const;

function probe(): { tree: UiNode; target: UiNode } {
  const target = node({ role: 'text', identifier: 't', label: 'Top row', rect: { x: 0, y: 10, width: 402, height: 80 } });
  const full = (children: UiNode[], extra: Partial<UiNode> = {}) => node({ role: 'container', rect: { ...BOX }, children, ...extra });
  const tree = full(
    [
      full([
        full([node({ role: 'scrollable', rect: { ...BOX }, children: [target, node({ role: 'button', identifier: 'b', label: 'B', rect: { x: 0, y: 200, width: 402, height: 50 } })] })]),
        full([
          full([], { identifier: 'dim' }),
          node({ role: 'container', identifier: 'card', rect: { x: 16, y: 301, width: 370, height: 220 }, children: [node({ role: 'button', identifier: 'close', label: 'Close', rect: { x: 30, y: 320, width: 100, height: 40 } })] }),
        ]),
      ]),
    ],
    { label: 'App' },
  );
  return { tree, target };
}

const stacked = stackedLayers;

const byRect = (tree: UiNode, r: Rect): UiNode =>
  [...everyNode(tree)].find((n) => n.rect.x === r.x && n.rect.y === r.y && n.rect.width === r.width && n.rect.height === r.height)!;

interface On {
  readonly device: DeviceScreen;
  readonly usable: UsableScreen;
}
const ON_IPHONE: On = { device: IPHONE, usable: USABLE };
const PIXEL_BOX: Rect = { x: 0, y: 0, width: 1080, height: 2220 };
const ON_PIXEL: On = {
  device: { width: 1080, height: 2220, statusBand: 66, navigationBand: 2154 },
  usable: { box: PIXEL_BOX, boxes: [PIXEL_BOX], oriented: PIXEL_BOX, from: 'device', statusBand: 66, navigationBand: 2154 },
};

async function tapSaid(tree: UiNode, target: UiNode, { device, usable }: On = ON_IPHONE, order?: Order): Promise<string> {
  const look = lookAt(tree, { ofKeyboard: () => false, cover: async () => undefined, corroborated: async () => false, remedy: NONE });
  try {
    const judge = await judgeTap({ viewport: async () => device }, 'id:t', { node: target, look }, usable, order === undefined ? {} : { eyes: { order } });
    return JSON.stringify(await judge.aim());
  } catch (e) {
    return (e as Error).message;
  }
}

const pixelSaid = async (tree: UiNode, target: UiNode, { device }: On = ON_IPHONE): Promise<string | undefined> =>
  overElement({ viewport: async () => device }, lookOn({ keyboard: undefined, keyboardAdvice: 'ADV' }, tree), target, { glyphs: true });

const colourSaid = async (tree: UiNode, target: UiNode, { device }: On = ON_IPHONE, order?: Order): Promise<string | undefined> =>
  overElement({ viewport: async () => device }, lookOn({ keyboard: undefined, keyboardAdvice: 'ADV' }, tree), target, { reads: colorSampleRect, glyphs: false, ...(order !== undefined && { eyes: { order } }) });

type Order = (question: PairQuestion) => Promise<readonly OrderSeen[]>;

function stopOf(tree: UiNode, target: UiNode, { device, usable }: On = ON_IPHONE) {
  const row: Row = { tree, found: [target], screen: usable };
  return play({ direction: 'down', fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: device }, [row, row]);
}

function beneathDim(box: Rect, content: UiNode[], dimmed = true): UiNode {
  const full = (children: UiNode[], extra: Partial<UiNode> = {}) => node({ role: 'container', rect: { ...box }, children, ...extra });
  return full([full([full(content), ...(dimmed ? [full([full([], { identifier: 'dim' })])] : [])])]);
}

const PRESENTED_FOR_THE_ELEMENT = presentedRemedy('pixel');
const PRESENTED_OVER = presentedRemedy('touch');

describe('one remedy for a target beneath a presented screen — the tap, the pixel assert and scroll_until agree', () => {
  const cases = async (): Promise<[string, UiNode, UiNode, MarkedLayer?][]> => {
    const screens = await stacked();
    const { tree, target } = probe();
    return [
      ['the probe: a scroll view\'s top row under the status bar, beneath an RN modal\'s dim', tree, target],
      ['the RN modal over the Finportal login: its header 0,0 402x102, centre under the status bar', screens.finportalForgot, byRect(screens.finportalForgot, { x: 0, y: 0, width: 402, height: 102 })],
      ['the SWIFT form beneath the Fees sheet: its header 0,0 402x116, centre under the status bar', screens.swiftFeesSheet, byRect(screens.swiftFeesSheet, { x: 0, y: 0, width: 402, height: 116 })],
      ['the SWIFT form beneath the Fees sheet: payee_street_input 24,869 354x52, centre below the screen', screens.swiftFeesSheet, byRect(screens.swiftFeesSheet, { x: 24, y: 869, width: 354, height: 52 })],
      ['the Contacts list beneath the New Contact sheet: a row behind the sheet\'s form', screens.contactsSheet, [...everyNode(screens.contactsSheet)].find((n) => n.label === 'Contact photo for Kate Bell')!],
    ];
  };

  it('the standing carries the presented remedy for every purpose — the tap, the plain stop, the fully stop and the pixel assert', async () => {
    for (const [name, tree, target] of await cases()) {
      const scene = sceneOf(tree);
      const of = (s: { kind: string; remedy?: { of: string } }) => (s.kind === 'reachable' ? 'reachable' : s.remedy?.of);
      expect({
        name,
        tap: of(scene.standing(target, USABLE, { of: 'tap' })),
        stop: of(scene.standing(target, USABLE, { of: 'stop' })),
        fully: of(scene.standing(target, USABLE, { of: 'fully' })),
        pixel: of(scene.standing(target, USABLE, { of: 'pixel', reads: (r) => r, glyphs: true })),
      }).toEqual({ name, tap: 'presented', stop: 'presented', fully: 'presented', pixel: 'presented' });
    }
  });

  it('each verb renders it in its own words: the tap refuses with "close it first", the pixel assert misses with it, scroll_until stops `presented`', async () => {
    for (const [name, tree, target] of await cases()) {
      const tap = await tapSaid(tree, target);
      expect({ name, tap: tap.endsWith(` — ${PRESENTED_OVER}; nothing was tapped`) }).toEqual({ name, tap: true });
      expect({ name, pixel: (await pixelSaid(tree, target))?.endsWith(PRESENTED_FOR_THE_ELEMENT) }).toEqual({ name, pixel: true });
      expect({ name, stop: stopOf(tree, target).outcome?.kind }).toEqual({ name, stop: 'presented' });
    }
  });

  it('the probe, word for word: the tap names the status bar it lies under and the presented screen\'s remedy in place of the bar\'s', async () => {
    const { tree, target } = probe();
    expect(await tapSaid(tree, target)).toBe(
      'id:t is under the status bar at (201,50), in the top 62 of the screen (tree units), where a tap goes to the status bar (rect 0,10 402x80) — ' +
        'a screen is presented over it (a modal or a sheet) — close it first; no scroll moves it out from under that screen; nothing was tapped',
    );
    expect(await pixelSaid(tree, target)).toBe(
      'the status bar is drawn over the element (element 0,10 402x80, status bar 0,0 402x62) — the capture would show it, not the element; ' +
        'a screen is presented over the element (a modal or a sheet) — close it first; no scroll moves the element out from under that screen',
    );
    expect(failureOf(stopOf(tree, target), 'id:t').message).toBe(
      'scroll_until id:t stopped before any swipe — element is in the viewport but under container id:dim (0,0 402x874), drawn over it — 0% of it shows — ' +
        'a screen is presented over it (a modal or a sheet) — close it first; no scroll moves it out from under that screen, and a swipe on it may dismiss it, so none was sent. ' +
        'Last rect {"x":0,"y":10,"width":402,"height":80} in a 402x874 viewport',
    );
  });

  it('a target off the screen beneath a presented screen: the tap says close it first, not "scroll_until it with fully: true first" — and none of it is drawn: its 5 pt on the screen lie below its form\'s 780', async () => {
    const screens = await stacked();
    const target = byRect(screens.swiftFeesSheet, { x: 24, y: 869, width: 354, height: 52 });
    expect(await tapSaid(screens.swiftFeesSheet, target)).toBe(`id:t is off screen at (201,895) on a 402x874 screen (rect 24,869 354x52) — ${PRESENTED_OVER}; nothing was tapped`);
  });

  it('every target of every tree with a presented screen: where a verb\'s standing names a presented surface, its remedy is the presented one, whatever its kind', async () => {
    const screens = await stacked();
    for (const [name, tree] of Object.entries(screens)) {
      const scene = sceneOf(tree);
      for (const screen of [USABLE, { ...USABLE, statusBand: undefined }]) {
        for (const target of everyNode(tree)) {
          if (target === tree || target.rect.width * target.rect.height === 0) continue;
          const standings = [
            scene.standing(target, screen, { of: 'tap' }),
            scene.standing(target, screen, { of: 'stop' }),
            scene.standing(target, screen, { of: 'fully' }),
            scene.standing(target, screen, { of: 'pixel', reads: (r) => r, glyphs: true }),
          ];
          for (const s of standings) {
            if (s.kind === 'reachable' || !s.facts.covers.some((c) => c.presented)) continue;
            expect({ name, rect: target.rect, kind: s.kind, remedy: s.remedy.of }).toEqual({ name, rect: target.rect, kind: s.kind, remedy: 'presented' });
          }
        }
      }
    }
  });
});

describe('presented first over a cut and over the soft keyboard — each verb\'s words', () => {
  const sliver = (dimmed: boolean) => {
    const target = node({ identifier: 't', rect: { x: 66, y: 1949, width: 948, height: 30 }, children: [node({ role: 'text', label: 'Payment details', rect: { x: 66, y: 1961, width: 948, height: 17 } })] });
    const form = node({ role: 'scrollable', clipsDescendants: true, rect: { x: 0, y: 242, width: 1080, height: 1736 }, children: [node({ identifier: 'filler', rect: { x: 66, y: 900, width: 948, height: 100 } }), target] });
    return { tree: beneathDim(PIXEL_BOX, [form, node({ role: 'button', label: 'CONTINUE', rect: { x: 66, y: 1979, width: 948, height: 132 } })], dimmed), target };
  };
  const CUT = "id:t is cut at its scroll container's bottom edge (container 0,242 1080x1736); only a 948x30 part of it shows, 30 deep across that edge, under the 65 a tap needs";

  it('a sliver its scroll container cuts, beneath a dim: the tap names the cut and the presented screen\'s remedy in place of the scroll; scroll_until stops `presented`', async () => {
    const { tree, target } = sliver(true);
    expect(await tapSaid(tree, target, ON_PIXEL)).toBe(`${CUT} — ${PRESENTED_OVER}; nothing was tapped`);
    expect(stopOf(tree, target, ON_PIXEL).outcome?.kind).toBe('presented');
  });

  it('…and with no dim, the cut\'s own remedy, a scroll toward the edge', async () => {
    const { tree, target } = sliver(false);
    expect(await tapSaid(tree, target, ON_PIXEL)).toMatch(new RegExp(`^${CUT.replace(/[()]/g, '\\$&')} — scroll_until it first \\(`));
  });

  const flushTitle = (dimmed: boolean) => {
    const target = node({ role: 'text', identifier: 't', label: 'Sound', rect: { x: 198, y: 2105, width: 428, height: 49 } });
    const list = node({ role: 'scrollable', clipsDescendants: true, rect: { x: 0, y: 596, width: 1080, height: 1558 }, children: [node({ identifier: 'row', rect: { x: 0, y: 2072, width: 1080, height: 82 }, children: [target] })] });
    return { tree: beneathDim(PIXEL_BOX, [list], dimmed), target };
  };
  const NAV_CUT =
    "the element may be cut at the navigation bar (element 198,2105 428x49, navigation bar from y 2154): it ends on the bar's top edge, as its scroll container 0,596 1080x1558 does, so the crop may read only what shows of it";

  it('an ocr assert on a title that may be cut at the navigation bar, beneath a dim: the cut named, the presented screen\'s remedy in place of the scroll', async () => {
    const { tree, target } = flushTitle(true);
    expect(await pixelSaid(tree, target, ON_PIXEL)).toBe(`${NAV_CUT} — ${PRESENTED_FOR_THE_ELEMENT}`);
  });

  it('…and with no dim, scroll it up', async () => {
    const { tree, target } = flushTitle(false);
    expect(await pixelSaid(tree, target, ON_PIXEL)).toBe(`${NAV_CUT} — scroll it up: scroll_until the element with \`fully: true\` first and re-run`);
  });

  const underBand = (dimmed: boolean) => {
    const target = node({ role: 'button', identifier: 't', rect: { x: 20, y: 480, width: 362, height: 100 } });
    return { tree: beneathDim(BOX, [node({ role: 'scrollable', rect: { ...BOX }, children: [target] })], dimmed), target };
  };
  const BAND: KeyboardLine = { y: 524, witnessed: false };
  const tapUnderBand = async (tree: UiNode, target: UiNode): Promise<string> => {
    idbLine.value = BAND;
    try {
      return await tapSaid(tree, target);
    } finally {
      idbLine.value = undefined;
    }
  };
  const UNDER = "id:t is under the soft keyboard: its centre (201,530) lies below the keyboard's top edge at y 524, where a tap presses the keyboard";

  it('a tap whose centre lies under the keyboard\'s band, the part above it beneath a dim: the keyboard named, the presented screen\'s remedy in place of hiding it', async () => {
    const { tree, target } = underBand(true);
    expect(await tapUnderBand(tree, target)).toBe(`${UNDER} — ${PRESENTED_OVER}; nothing was tapped`);
  });

  it('…and with no dim, scroll it or hide the keyboard', async () => {
    const { tree, target } = underBand(false);
    expect(await tapUnderBand(tree, target)).toMatch(new RegExp(`^${UNDER.replace(/[()]/g, '\\$&')} — scroll_until it first, or hide the keyboard`));
  });

  it('a pixel assert on an element idb\'s band meets, beneath a dim: the keyboard named, the presented screen\'s remedy in place of hiding it', async () => {
    const { tree, target } = underBand(true);
    idbLine.value = BAND;
    try {
      expect(await pixelSaid(tree, target)).toBe(`the soft keyboard covers the element (element 20,480 362x100, keyboard 0,524 402x350) — ${PRESENTED_FOR_THE_ELEMENT}`);
      const clear = underBand(false);
      expect(await pixelSaid(clear.tree, clear.target)).toMatch(/^the soft keyboard covers the element \(element 20,480 362x100, keyboard 0,524 402x350\) — hide it first and re-run/);
    } finally {
      idbLine.value = undefined;
    }
  });
});

describe('a target wholly out of the judged frame beneath a presented screen — presented judged of the node', () => {
  const popover = async (): Promise<UiNode> => parseWdaSource(await readFile(new URL('../fixtures/wda-capture-contacts-discard-popover.json', import.meta.url), 'utf8'));
  const inStatusBand = (tree: UiNode): { tree: UiNode; target: UiNode } => {
    let target: UiNode | undefined;
    const moved = (n: UiNode, dy?: number): UiNode => {
      const by = dy ?? (n.identifier === 'swift_payment.form.priority_select' ? -20 - n.rect.y : undefined);
      const out: UiNode = { ...n, rect: by === undefined ? n.rect : { ...n.rect, y: n.rect.y + by }, children: n.children.map((c) => moved(c, by)) };
      if (n.identifier === 'swift_payment.form.priority_select') target = out;
      return out;
    };
    const copy = moved(tree);
    return { tree: copy, target: target! };
  };
  const DISCARD_SHEET: MarkedLayer = { kind: 'actionSheet', label: 'Are you sure you want to discard this new contact?' };
  const cases = async (): Promise<[string, UiNode, UiNode, MarkedLayer?][]> => {
    const screens = await stacked();
    const discard = await popover();
    const band = inStatusBand(screens.swiftFeesSheet);
    return [
      ['the SWIFT form beneath the Fees half sheet: bank_country_select 24,1209 354x52, wholly below the screen', screens.swiftFeesSheet, byRect(screens.swiftFeesSheet, { x: 24, y: 1209, width: 354, height: 52 })],
      ['the New Contact sheet beneath the discard popover\'s action sheet: its text `add instant message` 20,1306, wholly below the screen', discard, [...everyNode(discard)].find((n) => n.role === 'text' && n.label === 'add instant message')!, DISCARD_SHEET],
      ['the SWIFT form beneath the Fees sheet: priority_select at 24,-20 354x52, wholly inside the status band', band.tree, band.target],
    ];
  };

  it('every purpose\'s standing carries the presented remedy — the tap, both stops, the ocr and the colour assert', async () => {
    for (const [name, tree, target] of await cases()) {
      const scene = sceneOf(tree);
      const of = (s: { kind: string; remedy?: { of: string } }) => (s.kind === 'reachable' ? 'reachable' : s.remedy?.of);
      expect({
        name,
        tap: of(scene.standing(target, USABLE, { of: 'tap' })),
        stop: of(scene.standing(target, USABLE, { of: 'stop' })),
        fully: of(scene.standing(target, USABLE, { of: 'fully' })),
        ocr: of(scene.standing(target, USABLE, { of: 'pixel', reads: (r) => r, glyphs: true })),
        colour: of(scene.standing(target, USABLE, { of: 'pixel', reads: colorSampleRect, glyphs: false })),
      }).toEqual({ name, tap: 'presented', stop: 'presented', fully: 'presented', ocr: 'presented', colour: 'presented' });
    }
  });

  it('each verb says "close it first": the tap refuses, the ocr and colour asserts miss, scroll_until stops before any swipe', async () => {
    for (const [name, tree, target, layer] of await cases()) {
      const [over, forTheElement] = [presentedRemedy('touch', layer), presentedRemedy('pixel', layer)];
      expect({ name, tap: (await tapSaid(tree, target)).endsWith(` — ${over}; nothing was tapped`) }).toEqual({ name, tap: true });
      expect({ name, ocr: (await pixelSaid(tree, target))?.endsWith(forTheElement) }).toEqual({ name, ocr: true });
      expect({ name, colour: (await colourSaid(tree, target))?.endsWith(forTheElement) }).toEqual({ name, colour: true });
      for (const direction of ['down', 'up'] as const) {
        const row: Row = { tree, found: [target], screen: USABLE };
        const message = failureOf(play({ direction, fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: IPHONE }, [row, row]), 'id:t').message;
        expect({ name, direction, stop: message.includes(over) && message.includes('stopped before any swipe') }).toEqual({ name, direction, stop: true });
      }
    }
  });

  it('a colour assert on a sliver beneath a presented sheet never measures the sheet: payee_street_input 24,869 354x52, 5 pt of it on the 402x874 screen beneath the Fees dim — none of them drawn, its form ending at 780 — misses with "close it first"', async () => {
    const screens = await stacked();
    const target = byRect(screens.swiftFeesSheet, { x: 24, y: 869, width: 354, height: 52 });
    expect(await colourSaid(screens.swiftFeesSheet, target)).toBe(
      `nothing of the element is drawn: it lies outside its scroll view scrollable (0,0 402x780) (element 24,869 354x52, screen 0,0 402x874) — ${PRESENTED_FOR_THE_ELEMENT}`,
    );
  });

  it('word for word, wholly below beneath the Fees sheet: the tap, and the colour assert — off the screen, the presented remedy in place of the scroll', async () => {
    const screens = await stacked();
    const target = byRect(screens.swiftFeesSheet, { x: 24, y: 1209, width: 354, height: 52 });
    expect(await tapSaid(screens.swiftFeesSheet, target)).toBe(`id:t is off screen at (201,1235) on a 402x874 screen (rect 24,1209 354x52) — ${PRESENTED_OVER}; nothing was tapped`);
    expect(await colourSaid(screens.swiftFeesSheet, target)).toBe(`nothing of the element lies on the screen (element 24,1209 354x52, screen 0,0 402x874) — ${PRESENTED_FOR_THE_ELEMENT}`);
  });

  it('…and with nothing presented, the same row below the screen is scrolled to: the tap "scroll_until it first", the colour and ocr asserts "scroll it on-screen"', async () => {
    const target = node({ role: 'button', identifier: 't', rect: { x: 24, y: 1209, width: 354, height: 52 } });
    const tree = beneathDim(BOX, [node({ role: 'scrollable', rect: { ...BOX }, children: [node({ role: 'button', identifier: 'top', rect: { x: 24, y: 100, width: 354, height: 52 } }), target] })], false);
    expect(await tapSaid(tree, target)).toBe('id:t is off screen at (201,1235) on a 402x874 screen (rect 24,1209 354x52) — scroll_until it first; nothing was tapped');
    const OFF = 'nothing of the element lies on the screen (element 24,1209 354x52, screen 0,0 402x874) — scroll it on-screen: scroll_until the element first and re-run';
    expect(await colourSaid(tree, target)).toBe(OFF);
    expect(await pixelSaid(tree, target)).toBe(OFF);
  });
});

describe('a sliver of the element on the screen thinner than the slack fails closed — never measured', () => {
  const movedTo = (tree: UiNode, id: string, y: number): { tree: UiNode; target: UiNode } => {
    let target: UiNode | undefined;
    const walk = (n: UiNode, dy?: number): UiNode => {
      const by = dy ?? (n.identifier === id ? y - n.rect.y : undefined);
      const out: UiNode = { ...n, rect: by === undefined ? n.rect : { ...n.rect, y: n.rect.y + by }, children: n.children.map((c) => walk(c, by)) };
      if (n.identifier === id) target = out;
      return out;
    };
    const copy = walk(tree);
    return { tree: copy, target: target! };
  };

  const toTheBottom = async (y: number) => {
    const moved = movedTo((await stacked()).swiftFeesSheet, 'swift_payment.form.payee_street_input', y);
    const grow = (n: UiNode): UiNode => ({ ...n, rect: n.role === 'scrollable' && n.rect.height === 780 ? { ...n.rect, height: 874 } : n.rect, children: n.children.map(grow) });
    const tree = grow(moved.tree);
    return { tree, target: [...everyNode(tree)].find((n) => n.identifier === 'swift_payment.form.payee_street_input')! };
  };

  it('payee_street_input at y 872 beneath the Fees dim: the colour and the ocr assert fail closed with "close it first", word for word', async () => {
    const { tree, target } = await toTheBottom(872);
    const said = `only a sliver of the element lies on the screen, too thin to measure (element 24,872 354x52, on the screen 24,872 354x2, screen 0,0 402x874) — ${PRESENTED_FOR_THE_ELEMENT}`;
    expect(await colourSaid(tree, target)).toBe(said);
    expect(await pixelSaid(tree, target)).toBe(said);
  });

  it('the slack\'s edge: at y 871, 3 pt on the screen, the sliver is measurable, and the dim over it is named — close it first', async () => {
    const { tree, target } = await toTheBottom(871);
    const said = `container "dismiss popup" (-402,-874 1206x2622) is drawn over the element (element 24,871 354x52) — the capture would show it, not the element; ${PRESENTED_FOR_THE_ELEMENT}`;
    expect(await colourSaid(tree, target)).toBe(said);
    expect(await pixelSaid(tree, target)).toBe(said);
  });

  it('…at y 872.5, 873 and 873.7: the same, never measured', async () => {
    for (const y of [872.5, 873, 873.7]) {
      const { tree, target } = await toTheBottom(y);
      for (const said of [await colourSaid(tree, target), await pixelSaid(tree, target)]) {
        expect({ y, said: said?.startsWith('only a sliver of the element lies on the screen, too thin to measure') && said.endsWith(PRESENTED_FOR_THE_ELEMENT) }).toEqual({ y, said: true });
      }
    }
  });

  it('…and as the form ends, at 780: the same rows lie outside it, never measured — close it first', async () => {
    for (const y of [871, 872, 873.7]) {
      const { tree, target } = movedTo((await stacked()).swiftFeesSheet, 'swift_payment.form.payee_street_input', y);
      for (const said of [await colourSaid(tree, target), await pixelSaid(tree, target)]) {
        expect({ y, said: said?.startsWith('nothing of the element is drawn: it lies outside its scroll view scrollable (0,0 402x780)') && said.endsWith(PRESENTED_FOR_THE_ELEMENT) }).toEqual({ y, said: true });
      }
    }
  });

  it('…and with nothing presented, the same sliver at the bottom edge, or at the top edge under the status band: scroll it on-screen', async () => {
    const SCROLL = 'scroll it on-screen: scroll_until the element first and re-run';
    const bottom = node({ role: 'button', identifier: 't', rect: { x: 24, y: 873, width: 354, height: 52 } });
    const top = node({ role: 'button', identifier: 't', rect: { x: 24, y: -50, width: 354, height: 51 } });
    for (const target of [bottom, top]) {
      const tree = beneathDim(BOX, [node({ role: 'scrollable', rect: { ...BOX }, children: [node({ role: 'button', identifier: 'mid', rect: { x: 24, y: 300, width: 354, height: 52 } }), target] })], false);
      for (const said of [await colourSaid(tree, target), await pixelSaid(tree, target)]) {
        expect({ rect: target.rect, said: said?.startsWith('only a sliver of the element lies on the screen, too thin to measure') && said.endsWith(SCROLL) }).toEqual({ rect: target.rect, said: true });
      }
    }
  });

  it('a whole element thinner than the slack lying on the screen is no sliver: a 402x1 divider is measured', async () => {
    const divider = node({ role: 'other', identifier: 't', rect: { x: 0, y: 400, width: 402, height: 1 } });
    const tree = beneathDim(BOX, [node({ role: 'scrollable', rect: { ...BOX }, children: [divider] })], false);
    expect(await colourSaid(tree, divider)).toBeUndefined();
    expect(await pixelSaid(tree, divider)).toBeUndefined();
  });
});

describe('residual: an undimmed partial sheet — the tap and the pixel assert say close it first, scroll_until strokes', () => {
  const undimmed = (y: number): { tree: UiNode; target: UiNode } => {
    const target = node({ role: 'button', identifier: 't', rect: { x: 24, y, width: 354, height: 52 } });
    const full = (children: UiNode[]) => node({ role: 'container', rect: { ...BOX }, children });
    const sheet = node({ role: 'scrollable', rect: { x: 0, y: 500, width: 402, height: 374 }, children: [node({ role: 'button', identifier: 'opt', label: 'Option', rect: { x: 20, y: 520, width: 362, height: 50 } })] });
    const tree = full([full([full([node({ role: 'scrollable', rect: { ...BOX }, children: [node({ role: 'button', identifier: 'mid', rect: { x: 24, y: 300, width: 354, height: 52 } }), target] })]), full([sheet])])]);
    return { tree, target };
  };

  it('wholly above the screen (y -300) and under the status bar (y 20): the tap and the colour assert close it first; scroll_until sends a stroke, never stops `presented`', async () => {
    for (const y of [-300, 20]) {
      const { tree, target } = undimmed(y);
      expect({ y, tap: (await tapSaid(tree, target)).endsWith(` — ${PRESENTED_OVER}; nothing was tapped`) }).toEqual({ y, tap: true });
      expect({ y, colour: (await colourSaid(tree, target))?.endsWith(PRESENTED_FOR_THE_ELEMENT) }).toEqual({ y, colour: true });
      const row: Row = { tree, found: [target], screen: USABLE };
      const played = play({ direction: 'up', fully: false, maxSwipes: 2, timeoutMs: 30_000, screen: IPHONE }, [row, row, row]);
      expect({ y, stroked: played.steps.some((s) => s.do === 'stroke'), stop: played.outcome?.kind }).toMatchObject({ y, stroked: true });
      expect(played.outcome?.kind).not.toBe('presented');
    }
  });
});

describe('a target outside what its scroll view draws — the tap, the pixel assert and scroll_until agree', () => {
  const atRest = (dimmed: boolean, ...more: UiNode[]) => {
    const name = node({ role: 'textfield', identifier: 't', rect: { x: 24, y: 801, width: 354, height: 52 } });
    const street = node({ role: 'textfield', identifier: 'street', rect: { x: 24, y: 869, width: 354, height: 52 } });
    const form = node({ role: 'scrollable', identifier: 'form', rect: { x: 0, y: 0, width: 402, height: 780 }, children: [node({ role: 'button', identifier: 'top', rect: { x: 24, y: 300, width: 354, height: 52 } }), name, street, ...more] });
    const tree: UiNode = { ...beneathDim(BOX, [form, node({ role: 'button', label: 'Continue to summary', rect: { x: 24, y: 780, width: 354, height: 44 } })], dimmed), unclippedFrames: true };
    return { tree, name, street };
  };
  const OUTSIDE = 'nothing of the element is drawn: it lies outside its scroll view scrollable id:form (0,0 402x780)';
  const INTO_VIEW = 'scroll it into view: scroll_until the element first and re-run';

  it('the tap refuses payee_name_input, its centre (201,827) on the bare background below the form: never "Tapped"', async () => {
    const { tree, name } = atRest(false);
    expect(await tapSaid(tree, name)).toBe('id:t is outside its scroll view scrollable id:form (0,0 402x780) at (201,827): nothing of it is drawn (rect 24,801 354x52) — scroll_until it first; nothing was tapped');
  });

  it('the colour and the ocr assert fail closed on payee_street_input, 5 pt of it on the screen and none drawn: never measured on the background', async () => {
    const { tree, street } = atRest(false);
    const said = `${OUTSIDE} (element 24,869 354x52, screen 0,0 402x874) — ${INTO_VIEW}`;
    expect(await colourSaid(tree, street)).toBe(said);
    expect(await pixelSaid(tree, street)).toBe(said);
  });

  it('scroll_until payee_name_input strokes — never "visible after 0 swipes"', () => {
    const { tree, name } = atRest(false);
    const played = stopOf(tree, name);
    expect(played.steps.some((s) => s.do === 'stroke')).toBe(true);
    expect(played.outcome?.kind).not.toBe('visible');
  });

  it('a sliver its scroll view\'s edge leaves, no thicker than the slack: the ocr assert fails closed naming the scroll view', async () => {
    const sliver = node({ role: 'button', identifier: 's', rect: { x: 24, y: 778, width: 354, height: 52 } });
    const { tree } = atRest(false, sliver);
    expect(await pixelSaid(tree, sliver)).toBe(
      `only a sliver of the element is drawn, too thin to measure: the rest lies outside its scroll view scrollable id:form (0,0 402x780) (element 24,778 354x52, drawn 24,778 354x2, screen 0,0 402x874) — ${INTO_VIEW}`,
    );
  });

  it('beneath a presented screen, each says close it first: the tap, the colour and ocr asserts, scroll_until stops `presented`', async () => {
    const { tree, name, street } = atRest(true);
    expect(await tapSaid(tree, name)).toBe(`id:t is outside its scroll view scrollable id:form (0,0 402x780) at (201,827): nothing of it is drawn (rect 24,801 354x52) — ${PRESENTED_OVER}; nothing was tapped`);
    expect(await colourSaid(tree, street)).toBe(`${OUTSIDE} (element 24,869 354x52, screen 0,0 402x874) — ${PRESENTED_FOR_THE_ELEMENT}`);
    expect(await pixelSaid(tree, name)).toBe(`${OUTSIDE} (element 24,801 354x52, screen 0,0 402x874) — ${PRESENTED_FOR_THE_ELEMENT}`);
    expect(stopOf(tree, name).outcome?.kind).toBe('presented');
  });
});

describe('a target beneath an alert — the tap, the pixel assert and scroll_until name the alert', () => {
  const alertForm = async () => parseWdaSource(await readFile(new URL('../fixtures/wda-synthetic-alert-over-form.json', import.meta.url), 'utf8'));
  const ofId = (tree: UiNode, id: string) => [...everyNode(tree)].find((n) => n.identifier === id)!;
  const ALERT = 'container "Leave the form" (41,365 320x172, reaching 0,0 402x874)';
  const CLOSE_IT = 'an alert is presented over it ("Leave the form") — close it first';

  it('the tap refuses a field of the form, under the alert at its centre: never "Tapped"', async () => {
    const tree = await alertForm();
    expect(await tapSaid(tree, ofId(tree, 'form.note_input'))).toBe(`id:t is under ${ALERT} at its centre (201,602), drawn over it; nothing of it shows — ${CLOSE_IT}; nothing was tapped`);
  });

  it('…and the form\'s full-screen Toolbar, of the dim\'s exact frame: refused, not moved', async () => {
    const tree = await alertForm();
    expect(await tapSaid(tree, ofId(tree, 'Toolbar'))).toBe(`id:t is under ${ALERT} at its centre (201,437), drawn over it; nothing of it shows — ${CLOSE_IT}; nothing was tapped`);
  });

  it('the alert\'s own buttons are tapped at their centre', async () => {
    const tree = await alertForm();
    const leave = [...everyNode(tree)].find((n) => n.role === 'button' && n.label === 'Leave')!;
    expect(JSON.parse(await tapSaid(tree, leave))).toEqual({ point: { x: 275, y: 497 } });
  });

  it('the colour and the ocr assert fail closed naming the alert, which reaches the whole screen', async () => {
    const tree = await alertForm();
    const said = `${ALERT} is drawn over the element (element 24,576 354x52) — the capture would show it, not the element; an alert is presented over the element ("Leave the form") — close it first`;
    expect(await colourSaid(tree, ofId(tree, 'form.note_input'))).toBe(said);
    expect(await pixelSaid(tree, ofId(tree, 'form.note_input'))).toBe(said);
  });

  it('scroll_until stops before any swipe, naming the alert', async () => {
    const tree = await alertForm();
    expect(failureOf(stopOf(tree, ofId(tree, 'form.note_input')), 'id:t').message).toBe(
      `scroll_until id:t stopped before any swipe — element is in the viewport but under ${ALERT} at its centre (201,602), drawn over it — 0% of it shows — ` +
        `${CLOSE_IT}, and a swipe would land on the alert, so none was sent. Last rect {"x":24,"y":576,"width":354,"height":52} in a 402x874 viewport`,
    );
  });

  it('a field below the fold beneath the alert: the tap says close it first, and scroll_until does not swipe — every touch-down lies on the alert', async () => {
    const tree = await alertForm();
    const field = ofId(tree, 'form.note_input');
    field.rect = { x: 24, y: 1200, width: 354, height: 52 };
    expect(await tapSaid(tree, field)).toBe(`id:t is off screen at (201,1226) on a 402x874 screen (rect 24,1200 354x52) — ${CLOSE_IT}; nothing was tapped`);
    expect(failureOf(stopOf(tree, field), 'id:t').message).toBe(
      `scroll_until id:t stopped before any swipe — element lies below the viewport, and the next swipe would touch down at (201,331) on ${ALERT} — ` +
        `${CLOSE_IT}, and a swipe would land on the alert, so none was sent. Last rect {"x":24,"y":1200,"width":354,"height":52} in a 402x874 viewport`,
    );
  });

  it('a target not in the tree: scroll_until sends no swipe under the alert — its touch-down lies on the alert, wherever it would land', async () => {
    const tree = await alertForm();
    const row: Row = { tree, found: [], screen: USABLE };
    const played = play({ direction: 'down', fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: IPHONE }, [row, row]);
    expect(played.steps.some((s) => s.do === 'stroke')).toBe(false);
    expect(failureOf(played, 'text:"Nothing like this"').message).toBe(
      `scroll_until text:"Nothing like this" stopped before any swipe — element is not in the tree, and the next swipe would touch down at (201,699) on ${ALERT} — ` +
        `${CLOSE_IT}, and a swipe would land on the alert, so none was sent.`,
    );
  });

  it('a target not in the tree with the bound already reached: the bound says nothing of where its held-back swipe would touch down — that is asked only on behalf of a target', async () => {
    const tree = await alertForm();
    const row: Row = { tree, found: [], screen: USABLE };
    const played = play({ direction: 'down', fully: false, maxSwipes: 0, timeoutMs: 30_000, screen: IPHONE }, [row]);
    expect(played.steps.some((s) => s.do === 'stroke')).toBe(false);
    expect(played.outcome).toMatchObject({ kind: 'bound', by: { of: 'maxSwipes' } });
    expect(played.outcome).not.toHaveProperty('presented');
  });
});


describe('a target not in the tree beneath a marked presented screen — scroll_until stops unless it strokes the sheet\'s own list', () => {
  const sheetOver = (own: 'form' | 'list'): UiNode => {
    const rows = Array.from({ length: 12 }, (_, i) => node({ role: 'text', label: `Row ${i}`, rect: { x: 0, y: 100 + 70 * i, width: 402, height: 60 } }));
    const beneath = node({ role: 'container', rect: { ...BOX }, children: [node({ role: 'scrollable', rect: { ...BOX }, children: rows })] });
    const bar = node({ role: 'container', rect: { x: 0, y: 62, width: 402, height: 56 }, children: [node({ role: 'button', label: 'Cancel', rect: { x: 16, y: 72, width: 70, height: 36 } })] });
    const body =
      own === 'form'
        ? node({ role: 'container', identifier: 'sheet.form', rect: { x: 0, y: 118, width: 402, height: 756 }, children: [node({ role: 'textfield', identifier: 'name', rect: { x: 20, y: 300, width: 362, height: 44 } })] })
        : node({ role: 'scrollable', identifier: 'sheet.list', rect: { x: 0, y: 118, width: 402, height: 700 }, children: [node({ role: 'text', label: 'Austria', rect: { x: 0, y: 130, width: 402, height: 44 } })] });
    const layer = node({ role: 'container', rect: { ...BOX }, presentation: 'screen', children: [bar, body] });
    return node({ role: 'container', label: 'App', rect: { ...BOX }, presentationsJudged: true, children: [node({ role: 'container', rect: { ...BOX }, children: [beneath, layer] })] });
  };
  const RULES = { direction: 'down', fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: IPHONE } as const;

  it('the touch-down on the sheet, off any scroll view of its own: no swipe — the stop names what of the sheet is there', () => {
    const row: Row = { tree: sheetOver('form'), found: [], screen: USABLE };
    const played = play(RULES, [row, row]);
    expect(played.steps.some((s) => s.do === 'stroke')).toBe(false);
    const failure = failureOf(played, 'text:"Nothing like this"');
    expect(failure.message).toBe(
      'scroll_until text:"Nothing like this" stopped before any swipe — element is not in the tree, and the next swipe would touch down at (201,699) on ' +
        `container id:sheet.form (0,118 402x756) — ${presentedRemedy('touch')}, and a swipe on it may dismiss it, so none was sent.`,
    );
  });

  it('…a plain failure, not absence: an optional step fails there, as beneath an alert', () => {
    const row: Row = { tree: sheetOver('form'), found: [], screen: USABLE };
    expect(failureOf(play(RULES, [row, row]), 'text:"Nothing like this"')).not.toBeInstanceOf(ElementNotFoundError);
  });

  it('the touch-down on the sheet\'s own list: a search inside the sheet keeps stroking', () => {
    const row: Row = { tree: sheetOver('list'), found: [], screen: USABLE };
    const played = play(RULES, [row, row, row]);
    expect(played.steps.some((s) => s.do === 'stroke')).toBe(true);
    expect(played.outcome?.kind).not.toBe('presented');
  });
});

describe('one remedy for a target under a cover whose order is not told — the tap, the pixel assert and scroll_until agree', () => {
  const lab = async (name: string) => readFile(new URL(`../fixtures/truth/ios-iphone17-ios27/${name}`, import.meta.url), 'utf8');
  const trees = async (): Promise<[string, UiNode][]> => [
    ['idb', parseIdbDescribeAll(await lab('blur-menu.idb.json'))],
    ['wda', parseWdaSource(await lab('blur-menu.wda.json'))],
  ];
  const c = (tree: UiNode) => [...everyNode(tree)].find((n) => n.identifier === 'lab.blur-menu.C')!;
  const OVERLAPPED = 'overlapped by button "Target W" (51,448 300x64) at its centre (201,502), the two listed in reading order: which is drawn on top is not told';

  it('the standing carries `unordered` for every purpose', async () => {
    for (const [name, tree] of await trees()) {
      const scene = sceneOf(tree);
      const of = (s: { kind: string; remedy?: { of: string } }) => (s.kind === 'reachable' ? 'reachable' : s.remedy?.of);
      expect({
        name,
        tap: of(scene.standing(c(tree), USABLE, { of: 'tap' })),
        stop: of(scene.standing(c(tree), USABLE, { of: 'stop' })),
        fully: of(scene.standing(c(tree), USABLE, { of: 'fully' })),
        pixel: of(scene.standing(c(tree), USABLE, { of: 'pixel', reads: colorSampleRect, glyphs: false })),
      }).toEqual({ name, tap: 'unordered', stop: 'unordered', fully: 'unordered', pixel: 'unordered' });
    }
  });

  it("the menu row W, under C listed after it: refused the same way — overlapped, the order not told, no scroll advised (ADR 0015's residual: still refused)", async () => {
    for (const [, tree] of await trees()) {
      const w = [...everyNode(tree)].find((n) => n.identifier === 'lab.blur-menu.W')!;
      expect(await tapSaid(tree, w)).toBe(
        'id:t is overlapped by button "Target C" (51,470 300x64) at its centre (201,480), the two listed in reading order: which is drawn on top is not told; ' +
          `only a 300x22 part of it shows, under the 24x24 a tap may be moved to — ${orderRemedyText({ of: 'unordered' }, 'touch')}; nothing was tapped`,
      );
      const failure = failureOf(play({ direction: 'down', fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: IPHONE }, [{ tree, found: [w], screen: USABLE }]), 'id:t').message;
      expect(failure).toMatch(/^scroll_until id:t stopped before any swipe — element is in the viewport but overlapped by button "Target C" .*; no swipe was sent — /);
    }
  });

  it('word for word: overlapped, the order not told, no scroll advised — scroll_until stops before any swipe', async () => {
    for (const [, tree] of await trees()) {
      expect(await tapSaid(tree, c(tree))).toBe(`id:t is ${OVERLAPPED}; only a 300x22 part of it shows, under the 24x24 a tap may be moved to — ${orderRemedyText({ of: 'unordered' }, 'touch')}; nothing was tapped`);
      expect(await colourSaid(tree, c(tree))).toBe(
        'button "Target W" (51,448 300x64) overlaps the element (element 51,470 300x64), the two listed in reading order: which is drawn on top is not told — ' +
          `the capture may show it, not the element; ${orderRemedyText({ of: 'unordered' }, 'pixel')}`,
      );
      const row: Row = { tree, found: [c(tree)], screen: USABLE };
      const failure = failureOf(play({ direction: 'down', fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: IPHONE }, [row]), 'id:t').message;
      expect(failure).toBe(
        `scroll_until id:t stopped before any swipe — element is in the viewport but ${OVERLAPPED} — 34% of it shows; no swipe was sent — ${orderRemedyText({ of: 'unordered' }, 'touch')}. ` +
          'Last rect {"x":51,"y":470,"width":300,"height":64} in a 402x874 viewport',
      );
    }
  });
});

describe('a refused tap on a target its moved tap keeps clear of a control listed before it, in reading order — the part it quotes says so', () => {
  const w = node({ role: 'button', label: 'W', rect: { x: 51, y: 390, width: 300, height: 40 } });
  const c = node({ role: 'button', label: 'C', identifier: 't', rect: { x: 51, y: 400, width: 300, height: 120 } });
  const banner = node({ role: 'image', label: 'Banner', rect: { x: 0, y: 440, width: 402, height: 100 } });
  const tree = node({ role: 'other', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [node({ role: 'other', rect: { x: 0, y: 0, width: 402, height: 874 }, readingOrder: true, children: [w, c, banner] })] });

  it('the tap names the control the 300x10 part is clear of; scroll_until counts the 300x40 showing', async () => {
    expect(await tapSaid(tree, c)).toBe(
      'id:t is overlapped by image "Banner" (0,440 402x100) at its centre (201,460), the two listed in reading order: which is drawn on top is not told; ' +
        `only a 300x10 part of it shows clear of button "W" (51,390 300x40), listed before it in reading order, under the 24x24 a tap may be moved to — ${orderRemedyText({ of: 'unordered' }, 'touch')}; nothing was tapped`,
    );
    const row: Row = { tree, found: [c], screen: USABLE };
    const failure = failureOf(play({ direction: 'down', fully: false, maxSwipes: 1, timeoutMs: 30_000, screen: IPHONE }, [row]), 'id:t').message;
    expect(failure).toMatch(/^scroll_until id:t stopped before any swipe — .* 33% of it shows; no swipe was sent — /);
  });
});

describe('one remedy for a target under a cover a screenshot saw drawn over it — and none for the one on top', () => {
  const lab = async (name: string) => readFile(new URL(`../fixtures/truth/ios-iphone17-ios27/${name}`, import.meta.url));
  const trees = async (): Promise<[string, UiNode][]> => [
    ['idb', parseIdbDescribeAll((await lab('blur-menu.idb.json')).toString('utf8'))],
    ['wda', parseWdaSource((await lab('blur-menu.wda.json')).toString('utf8'))],
  ];
  const byId = (tree: UiNode, id: string) => [...everyNode(tree)].find((n) => n.identifier === id)!;
  const eyesOver = async () => {
    const png = PNG.sync.read(await lab('blur-menu.png'));
    const asked: PairQuestion[] = [];
    const order: Order = async (q) => (asked.push(q), judgeOrder(png, 3, q));
    return { order, asked, sync: (q: PairQuestion) => (asked.push(q), judgeOrder(png, 3, q)) };
  };
  const RULES = { direction: 'down', fully: false, maxSwipes: 5, timeoutMs: 30_000, screen: IPHONE } as const;
  const SEEN = 'under button "Target W" (51,448 300x64) at its centre (201,502), drawn over it as a screenshot shows (the two are listed in reading order)';

  it('W, seen on top: tapped at its centre, its colour measured, reached with no swipe — each verb asking once', async () => {
    for (const [, tree] of await trees()) {
      const w = byId(tree, 'lab.blur-menu.W');
      const tap = await eyesOver();
      expect(await tapSaid(tree, w, ON_IPHONE, tap.order)).toBe('{"point":{"x":201,"y":480}}');
      expect(tap.asked.map((q) => q.pairs.map((p) => p.peer.identifier))).toEqual([['lab.blur-menu.C']]);
      const colour = await eyesOver();
      expect(await colourSaid(tree, w, ON_IPHONE, colour.order)).toBeUndefined();
      expect(colour.asked).toHaveLength(1);
      const stop = await eyesOver();
      const played = play(RULES, [{ tree, found: [w], screen: USABLE, order: stop.sync }]);
      expect(played.outcome).toMatchObject({ kind: 'visible', swipes: 0 });
      expect(played.asks).toEqual(['order']);
    }
  });

  it('C, seen under W: refused by every verb with one remedy — close a menu first, no scroll; scroll_until stops before any swipe', async () => {
    for (const [, tree] of await trees()) {
      const c = byId(tree, 'lab.blur-menu.C');
      expect(await tapSaid(tree, c, ON_IPHONE, (await eyesOver()).order)).toBe(
        `id:t is ${SEEN}; only a 300x22 part of it shows, under the 24x24 a tap may be moved to — ${orderRemedyText({ of: 'seenOver' }, 'touch')}; nothing was tapped`,
      );
      expect(await colourSaid(tree, c, ON_IPHONE, (await eyesOver()).order)).toBe(
        'button "Target W" (51,448 300x64) is drawn over the element (element 51,470 300x64) as a screenshot shows (the two are listed in reading order) — ' +
          `the capture would show it, not the element; ${orderRemedyText({ of: 'seenOver' }, 'pixel')}`,
      );
      const failure = failureOf(play(RULES, [{ tree, found: [c], screen: USABLE, order: (await eyesOver()).sync }]), 'id:t').message;
      expect(failure).toBe(
        `scroll_until id:t stopped before any swipe — element is in the viewport but ${SEEN} — 34% of it shows; no swipe was sent — ${orderRemedyText({ of: 'seenOver' }, 'touch')}. ` +
          'Last rect {"x":51,"y":470,"width":300,"height":64} in a 402x874 viewport',
      );
    }
  });

  it('a screenshot that could not tell: the order untold, said why, no screenshot advised again', async () => {
    const [[, tree]] = await trees();
    const w = byId(tree, 'lab.blur-menu.W');
    const untold: Order = async (q) => q.pairs.map(({ peer }) => ({ peer, as: 'order', seen: 'untold', why: 'the two look alike (ΔE 3.10)' }));
    const remedy = orderRemedyText({ of: 'unordered', why: 'the two look alike (ΔE 3.10)' }, 'touch');
    expect(remedy).toContain('a screenshot could not tell either (the two look alike (ΔE 3.10))');
    expect(remedy).not.toContain('see a screenshot');
    expect(await tapSaid(tree, w, ON_IPHONE, untold)).toBe(
      'id:t is overlapped by button "Target C" (51,470 300x64) at its centre (201,480), the two listed in reading order: which is drawn on top is not told; ' +
        `only a 300x22 part of it shows, under the 24x24 a tap may be moved to — ${remedy}; nothing was tapped`,
    );
  });

  it('no question where no cover is unordered: A, beneath the blur, is tapped and the eyes are not asked', async () => {
    const [[, tree]] = await trees();
    const eyes = await eyesOver();
    expect(await tapSaid(tree, byId(tree, 'lab.blur-menu.A'), ON_IPHONE, eyes.order)).toMatch(/^\{"point"/);
    expect(await colourSaid(tree, byId(tree, 'lab.blur-menu.A'), ON_IPHONE, eyes.order)).toBeUndefined();
    expect(eyes.asked).toEqual([]);
  });
});

describe('one remedy for a target under a drawn cover where neither lies in a scroll view (D87) — the tap, the pixel assert and scroll_until agree', () => {
  const r = (y: number, height: number): Rect => ({ x: 0, y, width: 402, height });
  const target = () => node({ role: 'button', label: 'T', identifier: 't', rect: r(400, 100) });
  const card = () => node({ role: 'image', label: 'Card', rect: r(380, 140) });
  const app = (children: UiNode[], extra: Partial<UiNode> = {}) => node({ role: 'other', rect: { ...BOX }, children, ...extra });
  const scroller = (children: UiNode[]) => node({ role: 'scrollable', rect: r(100, 774), children });
  const content = (children: UiNode[]) => node({ role: 'other', rect: r(100, 1600), children });
  const shape = (build: (t: UiNode, c: UiNode) => UiNode) => {
    const [t, c] = [target(), card()];
    return { tree: build(t, c), t };
  };
  const RUN = (t: UiNode, c: UiNode) => app([node({ role: 'other', rect: r(300, 300), children: [t, c] })]);
  const remedies = (tree: UiNode, t: UiNode) => {
    const scene = sceneOf(tree);
    const of = (s: { kind: string; remedy?: { of: string } }) => (s.kind === 'reachable' ? 'reachable' : s.remedy?.of);
    return [
      of(scene.standing(t, USABLE, { of: 'tap' })),
      of(scene.standing(t, USABLE, { of: 'stop' })),
      of(scene.standing(t, USABLE, { of: 'fully' })),
      of(scene.standing(t, USABLE, { of: 'pixel', reads: colorSampleRect, glyphs: false })),
    ];
  };
  const RULES = { direction: 'down', fully: false, maxSwipes: 1, timeoutMs: 30_000, screen: IPHONE } as const;
  const UNDER = 'under image "Card" (0,380 402x140) at its centre (201,450), drawn over it';

  it('the standing carries `bothPinned` for every purpose — siblings of a run in no scroll view, the cover listed after the target', () => {
    const run = shape(RUN);
    expect(remedies(run.tree, run.t)).toEqual(['bothPinned', 'bothPinned', 'bothPinned', 'bothPinned']);
  });

  it('word for word: the tap refuses, the colour assert misses, scroll_until stops before any swipe', async () => {
    const run = shape(RUN);
    expect(await tapSaid(run.tree, run.t)).toBe(`id:t is ${UNDER}; nothing of it shows — ${bothPinnedRemedyText('touch')}; nothing was tapped`);
    expect(await colourSaid(run.tree, run.t)).toBe(
      'image "Card" (0,380 402x140) is drawn over the element (element 0,400 402x100) — the capture would show it, not the element; ' +
        'no scroll moves the element out from under that: neither lies in a scroll view — if it is a menu or a popover, close it first; else assert something in the element that lies clear of it',
    );
    const played = play(RULES, [{ tree: run.tree, found: [run.t], screen: USABLE }]);
    expect(played.steps.filter((s) => s.do === 'stroke')).toEqual([]);
    expect(failureOf(played, 'id:t').message).toBe(
      `scroll_until id:t stopped before any swipe — element is in the viewport but ${UNDER} — 0% of it shows; no swipe was sent — ` +
        'no scroll moves it out from under that: neither lies in a scroll view — if it is a menu or a popover, close it first; ' +
        'if a screenshot shows this element on top, tap it by coordinates. ' +
        'Last rect {"x":0,"y":400,"width":402,"height":100} in a 402x874 viewport',
    );
  });

  it('either in a scroll view, or the ancestry untold, keeps the scroll — scroll_until strokes', () => {
    const shapes = [
      ['a pinned section header beside its rows in the scroll view\'s one content container', shape((t, c) => app([scroller([content([node({ role: 'other', rect: r(300, 300), children: [t, c] })])])]))],
      ['a sticky header and a row, both children of the scroll view', shape((t, c) => app([scroller([t, c])]))],
      ['a FAB outside the scroll view', shape((t, c) => app([scroller([content([t])]), c]))],
      ["idb's flat list", shape((t, c) => app([t, c], { flatList: true }))],
    ] as const;
    for (const [name, { tree, t }] of shapes) {
      expect({ name, remedies: remedies(tree, t) }).toEqual({ name, remedies: ['scroll', 'scroll', 'scroll', 'stuck'] });
      const row: Row = { tree, found: [t], screen: USABLE };
      const played = play(RULES, [row, row]);
      expect({ name, strokes: played.steps.filter((s) => s.do === 'stroke').length }).toEqual({ name, strokes: 1 });
    }
  });

  const dumpNode = (id: string, bounds: string, kids = '', extra = '') =>
    `<node index="0" text="" resource-id="${id}" class="android.view.View" package="dev.averi.lab" content-desc="" clickable="${id === '' ? 'false' : 'true'}" enabled="true" ${extra}scrollable="${extra === '' ? 'false' : 'true'}" bounds="${bounds}">${kids}</node>`;
  const composeRun = (scrolled: boolean): UiNode => {
    const banner = '<node index="0" text="Banner" resource-id="" class="android.widget.TextView" package="dev.averi.lab" content-desc="" clickable="false" enabled="true" scrollable="false" bounds="[400,940][680,1010]" />';
    const run = dumpNode('', '[0,0][1080,2220]', dumpNode('lab.t', '[127,800][952,1000]') + dumpNode('lab.card', '[66,850][1014,1100]', banner));
    const compose = `<node index="0" text="" resource-id="" class="androidx.compose.ui.platform.ComposeView" package="dev.averi.lab" content-desc="" clickable="false" enabled="true" scrollable="false" bounds="[0,0][1080,2220]">${scrolled ? dumpNode('', '[0,0][1080,2220]', run, 'focusable="true" ') : run}</node>`;
    return parseDump(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.averi.lab" content-desc="" clickable="false" enabled="true" scrollable="false" bounds="[0,0][1080,2220]">${compose}</node></hierarchy>`);
  };
  const ANDROID_RULES = { direction: 'down', fully: false, maxSwipes: 1, timeoutMs: 30_000, screen: ON_PIXEL.device } as const;
  const androidRemedies = (tree: UiNode, t: UiNode) => {
    const scene = sceneOf(tree);
    const of = (s: { kind: string; remedy?: { of: string } }) => (s.kind === 'reachable' ? 'reachable' : s.remedy?.of);
    return (['tap', 'stop', 'fully'] as const).map((p) => of(scene.standing(t, ON_PIXEL.usable, { of: p }))).concat(of(scene.standing(t, ON_PIXEL.usable, { of: 'pixel', reads: colorSampleRect, glyphs: false })));
  };

  it('Compose, uiautomator-shaped: a drawn later sibling in an unmarked run, neither in a scroll container — `bothPinned`, scroll_until stops with no stroke; in a scroll container, it strokes', () => {
    const run = composeRun(false);
    const t = [...everyNode(run)].find((n) => n.identifier === 'lab.t')!;
    expect(androidRemedies(run, t)).toEqual(['bothPinned', 'bothPinned', 'bothPinned', 'bothPinned']);
    const played = play(ANDROID_RULES, [{ tree: run, found: [t], screen: ON_PIXEL.usable }]);
    expect(played.steps.filter((s) => s.do === 'stroke')).toEqual([]);
    expect(failureOf(played, 'id:t').message).toMatch(/^scroll_until id:t stopped before any swipe — element is in the viewport but under container id:lab\.card .*; no swipe was sent — no scroll moves it out from under that: neither lies in a scroll view — /);
    const scrolled = composeRun(true);
    const st = [...everyNode(scrolled)].find((n) => n.identifier === 'lab.t')!;
    expect(androidRemedies(scrolled, st).includes('bothPinned')).toBe(false);
    const row: Row = { tree: scrolled, found: [st], screen: ON_PIXEL.usable };
    expect(play(ANDROID_RULES, [row, row]).steps.filter((s) => s.do === 'stroke')).toHaveLength(1);
  });
});

describe('one remedy for a target cut by a later node where neither lies in a scroll view (D88) — the tap, the stops and the pixel assert agree', () => {
  const view = (id: string, bounds: string, kids = '', scrollable = false, cls = 'android.view.View') =>
    `<node index="0" text="" resource-id="${id}" class="${cls}" package="dev.averi.lab" content-desc="" clickable="${id === '' ? 'false' : 'true'}" enabled="true" ${scrollable ? 'focusable="true" ' : ''}scrollable="${scrollable}" bounds="${bounds}">${kids}</node>`;
  const textUnderBar = (scrolled: 'none' | 'both' | 'target', cls = 'android.view.View'): { tree: UiNode; t: UiNode } => {
    const label = '<node index="0" text="Continue" resource-id="" class="android.widget.TextView" package="dev.averi.lab" content-desc="" clickable="false" enabled="true" scrollable="false" bounds="[447,2000][633,2066]" />';
    const rows = view('lab.w', '[127,692][952,868]') + view('lab.t', '[127,1934][952,1956]', '', false, cls);
    const bar = view('lab.continue', '[66,1956][1014,2110]', label);
    const run = view('', '[0,0][1080,2220]', scrolled === 'target' ? view('', '[0,0][1080,2220]', rows, true) + bar : rows + bar);
    const compose = `<node index="0" text="" resource-id="" class="androidx.compose.ui.platform.ComposeView" package="dev.averi.lab" content-desc="" clickable="false" enabled="true" scrollable="false" bounds="[0,0][1080,2220]">${scrolled === 'both' ? view('', '[0,0][1080,2220]', run, true) : run}</node>`;
    const tree = parseDump(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.averi.lab" content-desc="" clickable="false" enabled="true" scrollable="false" bounds="[0,0][1080,2220]">${compose}</node></hierarchy>`);
    return { tree, t: [...everyNode(tree)].find((n) => n.identifier === 'lab.t')! };
  };
  const kinds = (tree: UiNode, t: UiNode, { usable }: On) => {
    const scene = sceneOf(tree);
    const of = (s: { kind: string; remedy?: { of: string } }) => (s.kind === 'reachable' ? 'reachable' : `${s.kind} ${s.remedy?.of}`);
    return (['tap', 'stop', 'fully'] as const).map((p) => of(scene.standing(t, usable, { of: p }))).concat(of(scene.standing(t, usable, { of: 'pixel', reads: colorSampleRect, glyphs: false })));
  };
  const rules = ({ device }: On, fully = false) => ({ direction: 'down', fully, maxSwipes: 1, timeoutMs: 30_000, screen: device }) as const;
  const strokes = (tree: UiNode, t: UiNode, on: On, fully = false, reads = 2) => {
    const row: Row = { tree, found: [t], screen: on.usable };
    return play(rules(on, fully), Array.from({ length: reads }, () => row));
  };
  const CUT =
    'cut at its bottom edge by container id:lab.continue (66,1956 948x154), drawn after it — the dump (Compose\'s, on Android) leaves out of a node\'s bounds what a later node covers, so the rest of it may lie under that container';
  const PINNED_CUT =
    'no scroll moves it out from under that: neither lies in a scroll view — if it is a menu or a popover, close it first; only if a screenshot shows it whole — a control that thin laid flush against that container — tap it by coordinates';

  it('Android text-under-bar P: `cut` by the later Continue for the tap and both stops, `bothPinned` for every purpose — as the pixel assert, which judges it `covered`', () => {
    for (const cls of ['android.view.View', 'android.widget.Button']) {
      const { tree, t } = textUnderBar('none', cls);
      expect({ cls, kinds: kinds(tree, t, ON_PIXEL) }).toEqual({ cls, kinds: ['cut bothPinned', 'cut bothPinned', 'cut bothPinned', 'covered bothPinned'] });
    }
  });

  it('the cut\'s `bothPinned` remedy carries the node it is pinned under, Continue — and scroll_until\'s one question holds for it', () => {
    const { tree, t } = textUnderBar('none');
    const scene = sceneOf(tree);
    for (const of of ['tap', 'stop', 'fully'] as const) {
      const s = scene.standing(t, ON_PIXEL.usable, { of });
      expect({ of, kind: s.kind, under: s.kind === 'cut' && s.remedy.of === 'bothPinned' ? s.remedy.under.identifier : undefined, noScroll: noScrollStanding(s) }).toEqual({
        of,
        kind: 'cut',
        under: 'lab.continue',
        noScroll: true,
      });
    }
    const scrolled = textUnderBar('both', 'android.widget.Button');
    expect(noScrollStanding(sceneOf(scrolled.tree).standing(scrolled.t, ON_PIXEL.usable, { of: 'stop' }))).toBe(false);
    const w = [...everyNode(tree)].find((n) => n.identifier === 'lab.w')!;
    const reached = scene.standing(w, ON_PIXEL.usable, { of: 'stop' });
    expect({ kind: reached.kind, noScroll: noScrollStanding(reached) }).toEqual({ kind: 'reachable', noScroll: false });
  });

  it('word for word: the tap refuses with the one clause and the cut\'s way past; scroll_until (plain and fully) stops before any swipe', async () => {
    const { tree, t } = textUnderBar('none');
    expect(cutPinnedRemedyText({ of: 'bothPinned', under: [...everyNode(tree)].find((n) => n.identifier === 'lab.continue')! })).toBe(PINNED_CUT);
    expect(await tapSaid(tree, t, ON_PIXEL)).toBe(`id:t is ${CUT}; only a 825x22 part of it shows, at 127,1934, 22 deep across that edge, under the 65 a tap needs — ${PINNED_CUT}; nothing was tapped`);
    for (const fully of [false, true]) {
      const played = strokes(tree, t, ON_PIXEL, fully, 1);
      expect({ fully, strokes: played.steps.filter((s) => s.do === 'stroke').length }).toEqual({ fully, strokes: 0 });
      expect(failureOf(played, 'id:t').message).toBe(
        `scroll_until id:t stopped before any swipe — element is in the viewport but ${CUT}; only a 825x22 part of it shows, at 127,1934, 22 deep across that edge, under the 65 a tap needs; ` +
          `no swipe was sent — ${PINNED_CUT}. Last rect {"x":127,"y":1934,"width":825,"height":22} in a 1080x2220 viewport`,
      );
    }
  });

  it('either in a scroll view — the pair in one, or P in one under the bar pinned after it — keeps the scroll: scroll_until strokes', async () => {
    for (const scrolled of ['both', 'target'] as const) {
      const { tree, t } = textUnderBar(scrolled, 'android.widget.Button');
      expect({ scrolled, kinds: kinds(tree, t, ON_PIXEL).slice(0, 3) }).toEqual({ scrolled, kinds: ['cut scroll', 'cut scroll', 'cut scroll'] });
      expect(await tapSaid(tree, t, ON_PIXEL)).toMatch(/ — scroll_until it out from under that container first \(/);
      expect({ scrolled, strokes: strokes(tree, t, ON_PIXEL).steps.filter((s) => s.do === 'stroke').length }).toEqual({ scrolled, strokes: 1 });
    }
  });

  const underBar = (barBottom: number) => {
    const field = node({ role: 'textfield', identifier: 't', rect: { x: 55, y: barBottom, width: 970, height: 42 } });
    const tree = node({ role: 'container', rect: { ...PIXEL_BOX }, children: [field, node({ role: 'button', identifier: 'bar', rect: { x: 0, y: barBottom - 132, width: 1080, height: 132 } })] });
    return play(rules(ON_PIXEL), [{ tree, found: [field], screen: ON_PIXEL.usable, cover: coverOver({ x: 0, y: 1398, width: 1080, height: 822 }) }]);
  };
  const HIDE = '(press_key back from the MCP tools; `dismissKeyboard: true` on the fill before this step in a flow)';

  it('a bar riding on the soft keyboard: scroll_until stops before any swipe, the keyboard named first — it moves that bar, though no scroll does', () => {
    const played = underBar(1370);
    expect(played.steps.filter((s) => s.do === 'stroke')).toEqual([]);
    expect(failureOf(played, 'id:t').message).toContain(
      `; no swipe was sent — the soft keyboard is up (its top edge at y 1398): dismiss it first ${HIDE} — a bar riding on it goes down with it — else no scroll moves it out from under that: neither lies in a scroll view — `,
    );
  });

  it('a bar 66 px above the line, not read as riding (ADR 0013\'s stacked buttons): hiding the keyboard named as a way that may move it — else the one clause', () => {
    const played = underBar(1332);
    expect(played.steps.filter((s) => s.do === 'stroke')).toEqual([]);
    expect(failureOf(played, 'id:t').message).toContain(
      `; no swipe was sent — the soft keyboard is up (its top edge at y 1398): hiding it may move that button ${HIDE} — else no scroll moves it out from under that: neither lies in a scroll view — `,
    );
  });

  it('reached by a stroke, then found `bothPinned` — under a drawn cover, or cut by a later node: "no further swipe was sent"', () => {
    const below = ({ role, identifier }: UiNode): { tree: UiNode; t: UiNode } => {
      const t = node({ role, label: 'T', identifier, rect: { x: 0, y: 2400, width: 1080, height: 100 } });
      const scroller = node({ role: 'scrollable', rect: { x: 0, y: 100, width: 1080, height: 2000 }, children: [node({ role: 'other', rect: { x: 0, y: 100, width: 1080, height: 3000 }, children: [t] })] });
      return { tree: node({ role: 'other', rect: { ...PIXEL_BOX }, children: [scroller] }), t };
    };
    const covered = (): { tree: UiNode; t: UiNode } => {
      const t = node({ role: 'button', label: 'T', identifier: 't', rect: { x: 0, y: 1000, width: 1080, height: 100 } });
      const card = node({ role: 'image', label: 'Card', rect: { x: 0, y: 980, width: 1080, height: 140 } });
      return { tree: node({ role: 'other', rect: { ...PIXEL_BOX }, children: [node({ role: 'other', rect: { x: 0, y: 900, width: 1080, height: 300 }, children: [t, card] })] }), t };
    };
    for (const [name, then] of [['covered', covered], ['cut', () => textUnderBar('none')]] as const) {
      const next = then();
      const first = below(next.t);
      const played = play({ ...rules(ON_PIXEL), maxSwipes: 3 }, [
        { tree: first.tree, found: [first.t], screen: ON_PIXEL.usable },
        { tree: next.tree, found: [next.t], screen: ON_PIXEL.usable },
      ]);
      expect({ name, strokes: played.steps.filter((s) => s.do === 'stroke').length, stop: played.outcome?.kind }).toEqual({ name, strokes: 1, stop: 'overlapped' });
      expect({ name, said: failureOf(played, 'id:t').message }).toEqual({
        name,
        said: expect.stringMatching(/; no further swipe was sent — no scroll moves it out from under that: neither lies in a scroll view — /),
      });
    }
  });

  it('a cut by its clipping container keeps the scroll — the rest lies past that edge, not under a node', () => {
    const t = node({ role: 'button', identifier: 't', label: 'T', rect: { x: 0, y: 500, width: 402, height: 10 }, children: [node({ role: 'text', label: 'T', rect: { x: 0, y: 500, width: 402, height: 30 } })] });
    const clip = node({ role: 'other', clipsDescendants: true, rect: { x: 0, y: 100, width: 402, height: 410 }, children: [t] });
    const tree = node({ role: 'other', rect: { ...BOX }, children: [clip] });
    const scene = sceneOf(tree);
    const tap = scene.standing(t, USABLE, { of: 'tap' });
    expect(tap.kind === 'cut' && tap.cut.by === undefined ? tap.remedy.of : tap.kind).toBe('scroll');
    expect(scene.clips.inScroller(t)).toBe(true);
  });
});
