import { KEYBOARD_ROLE, type AppHolder, type DeviceAdapter, type DeviceScreen, type FocusedWindow, type Key, type KeyboardOracle, type KeyboardPanels, type KeyboardWitness, type DeepLinkOptions, type LaunchOptions, type Point, type Rect, type SideGestureInsets, type SoftKeyboard, type Stroke, type TypingDelivery, type UiNode } from '../../src/adapters/types.js';
import type { RgbaImage } from '../../src/verify/capture.js';
import { NOT_PRINTABLE_ASCII, type Typeable } from '../../src/adapters/typeable.js';
import { NO_EYES } from './eyes.js';

export const node = (partial: Partial<UiNode>): UiNode => ({
  role: 'other',
  label: null,
  identifier: null,
  value: null,
  rect: { x: 0, y: 0, width: 10, height: 10 },
  children: [],
  ...partial,
});

/** `n`, whose children throw `walked` when read: a node a walk must not look under. */
export const unwalkable = (n: UiNode, walked: string): UiNode =>
  Object.defineProperty(n, 'children', {
    get: () => {
      throw new Error(walked);
    },
  });

/** Each element gets a distinct rect so coordinate taps map back to one node. */
let nextY = 0;
export const resetLayout = () => {
  nextY = 0;
};
export const el = (partial: Partial<UiNode>): UiNode => {
  nextY += 20;
  return node({ rect: { x: 0, y: nextY, width: 100, height: 10 }, ...partial });
};

/**
 * A decoded image of a given size whose pixels are never read: for fixtures
 * that exercise the png SCALE or the crop (verify/capture.ts, the text
 * table's regions) and never a colour. The empty buffer makes any pixel read
 * an out-of-range index, so a test that starts reading pixels fails loudly
 * instead of measuring zeros.
 */
export const sizeOnlyPng = (width: number, height: number): RgbaImage => ({ width, height, data: Buffer.alloc(0) });

export const screen = (...children: UiNode[]): UiNode =>
  node({ role: 'container', rect: { x: 0, y: 0, width: 1000, height: 2000 }, children });

/** The band the keyboard draws over on the measured iOS login (K1, with the AutoFill bar; docs/bugs/2026-10-05-ios-tap-lands-on-soft-keyboard.md), in points. */
export const IOS_LOGIN_BAND: Rect = { x: 0, y: 539, width: 402, height: 335 };

/** The keyboard's band as the WDA source marks it (tests/adapters/wda-source-keyboard.test.ts pins the parser): a KEYBOARD_ROLE node over `band`, the keys inside it. */
export const bandNode = (band: Rect = IOS_LOGIN_BAND): UiNode =>
  node({ role: KEYBOARD_ROLE, rect: { ...band }, children: [node({ role: 'container', rect: { x: 0, y: 583, width: 402, height: 233 } })] });

/** The keyboard leaving: the band is gone from `live` on the next read. */
export const dropBand = (live: UiNode): void => {
  live.children = live.children.filter((c) => c.role !== KEYBOARD_ROLE);
};

/** The app as measured (K5b): a tap on `id` hides the keyboard — for `FakeAdapter.onTap`. */
export const hidesKeyboardOn =
  (id: string): FakeAdapter['onTap'] =>
  (tapped, self) => {
    if (tapped === id) dropBand(self.live());
  };

/**
 * The measured iOS login, in points: the title `login_title` above the
 * keyboard, the password field (clear of the band unless `password` moves it
 * under), `login_submit` at {36,547,141,48} (centre 107,571) under
 * IOS_LOGIN_BAND (`band: null` is the same screen with the keyboard parked),
 * on an adapter as IosAdapter: no oracle, and `keyboardAdvice` set to the
 * sentence the refusals quote. `onTap` plays the app (`hidesKeyboardOn`).
 */
export function iosLoginFake({
  band = IOS_LOGIN_BAND,
  password = { x: 90, y: 479, width: 222, height: 20 },
  keyboardAdvice = 'ADVICE',
  onTap,
}: { band?: Rect | null; password?: Rect; keyboardAdvice?: string; onTap?: FakeAdapter['onTap'] } = {}): FakeAdapter {
  const fake = new FakeAdapter(
    {
      login: node({
        role: 'container',
        rect: { x: 0, y: 0, width: 402, height: 874 },
        children: [
          node({ role: 'text', identifier: 'login_title', label: 'Prihlásenie', rect: { x: 36, y: 291, width: 330, height: 24 } }),
          node({ role: 'textfield', identifier: 'login_password', rect: { ...password } }),
          node({ role: 'button', identifier: 'login_submit', rect: { x: 36, y: 547, width: 141, height: 48 } }),
          ...(band === null ? [] : [bandNode(band)]),
        ],
      }),
    },
    'login',
    onTap,
  );
  fake.platform = 'ios';
  fake.keyboard = undefined; // as IosAdapter: no oracle
  fake.keyboardAdvice = keyboardAdvice;
  return fake;
}

/**
 * Typing that lands one read late (D35 → L5's value-poll pins, ADR 0040): `typeText` records the text, the field
 * stays as it was for the first read after it, and the read after that shows the value — so a fill's read-back polls
 * exactly one round, and the test can pin that round's cadence.
 */
export function lateTyping(fake: FakeAdapter): void {
  let pending: string | undefined;
  fake.typeText = async (text) => {
    fake.typed.push(text);
    pending = text;
  };
  const origTree = fake.uiTree.bind(fake);
  let typedReads = 0;
  fake.uiTree = async () => {
    if (pending !== undefined && typedReads++ === 1 && fake.focused) {
      fake.focused.value = pending;
      pending = undefined;
    }
    return origTree();
  };
}

/**
 * What the fake types by default (types.ts#DeviceAdapter.typeable, ADR 0037): printable ASCII, as both real adapters —
 * so a test typing through the fake is refused where the device would refuse it.
 */
export const FAKE_TYPEABLE: Typeable = { refuses: NOT_PRINTABLE_ASCII, says: 'the fake types only printable ASCII (U+0020–U+007E)', otherPath: 'The fake has no other typing path.' };

/** A fake that types anything: for a test of what is typed, not of what an adapter refuses. */
export const PERMISSIVE: Typeable = { refuses: /(?!)/u, says: 'the fake types anything', otherPath: 'The fake has no other typing path.' };

/**
 * Programmable fake device: named screens, tap-driven transitions.
 * `onTap(identifier)` mutates `current` to simulate the app reacting.
 */
export class FakeAdapter implements DeviceAdapter {
  /** Assignable: the fake stands in for both platforms (a fill's keyboard dismissal, a verify run's legs). */
  platform: 'android' | 'ios' = 'android';
  /** Assignable: the fake's typing lands when typeText returns (types.ts#TypingDelivery); a test of Android's queue sets `may-arrive-late`. */
  typingDelivery: TypingDelivery = 'on-return';
  /** Assignable: what typeText types — FAKE_TYPEABLE, printable ASCII; a test of typing a wider set sets PERMISSIVE. */
  typeable: Typeable = FAKE_TYPEABLE;
  /**
   * Assignable: the settle cadence fact (types.ts#DeviceAdapter.settleCadenceMs) — absent unless a test sets it. The
   * real sources have it (idb 300, WDA 300); Android sets none.
   */
  settleCadenceMs?: number;
  /** Each DeviceAdapter.noteDroppedTail a fill sent, in order with the typing: the index into `typed` it came after. */
  droppedTails: number[] = [];
  current: string;
  taps: string[] = [];
  typed: string[] = [];
  launches: ({ appId: string } & LaunchOptions)[] = [];
  appRunning = true;
  /** Every swipe drawn, with the duration when the caller passed one (absent otherwise, so a `{ from, to }` literal still equals it). */
  swipes: (Stroke & { durationMs?: number })[] = [];
  screenshots: Buffer[] = [];
  /**
   * Opaque bytes, not a png — enough for every caller that never decodes.
   * Not empty: DeviceAdapter.screenshot never returns 0 bytes, and the
   * capture refuses an adapter that does (verify/shot.ts#captureShot).
   */
  nextScreenshot: Buffer = Buffer.from('fake:screen');
  logLines: string[] = [];
  /** Every `logs` read, as the duration it asked for (types.ts#DeviceAdapter.logs: the last N seconds). */
  readonly logReads: number[] = [];
  /** Assignable: the window manager's word (types.ts#DeviceAdapter.focusedWindow) — absent, as on iOS, unless a test sets it. */
  focusedWindow?: () => Promise<FocusedWindow>;
  /** Assignable: Android's side gesture insets for a raw swipe (types.ts#DeviceAdapter.sideGestureInsets) — absent, as on iOS, unless a test sets it. */
  sideGestureInsets?: (stroke: Stroke) => Promise<SideGestureInsets | undefined>;

  constructor(
    private screens: Record<string, UiNode>,
    start: string,
    /** Reassignable, like `onKey`: a test may script the app's reaction after building the fake (a dismissal tap that hides the keyboard, stage B). */
    public onTap: (id: string, self: FakeAdapter) => void = () => {},
  ) {
    this.current = start;
  }

  async uiTree(_opts?: Parameters<DeviceAdapter['uiTree']>[0]): Promise<UiNode> {
    // A SNAPSHOT, as both real adapters return (each read parses a fresh object
    // graph). Handing out the live screen let a node mutated by a later fake
    // `tap` rewrite what an earlier read "saw", which made the clear-on-focus
    // fill test unable to fail.
    return structuredClone(this.screens[this.current]);
  }

  async tap(x: number, y: number): Promise<void> {
    const hit = (n: UiNode): UiNode | undefined => {
      for (const c of n.children) {
        const found = hit(c);
        if (found) return found;
      }
      const { rect } = n;
      const inside = x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      return inside && n.identifier ? n : undefined;
    };
    const target = hit(this.screens[this.current]); // the LIVE node: typeText/clearText must mutate the real field
    if (!target?.identifier) throw new Error(`FakeAdapter: nothing tappable at (${x},${y})`);
    this.taps.push(target.identifier);
    this.tapPoints.push({ x, y });
    this.focused = target.role === 'textfield' ? target : undefined;
    this.onTap(target.identifier, this);
  }

  /** Where each recorded tap landed, in step with `taps` — for tests that care about the POINT, not only the node. */
  tapPoints: { x: number; y: number }[] = [];

  /**
   * The soft-keyboard oracle (KeyboardOracle) — ABSENT until a test attaches
   * one (`attachKeyboard`), as on the real adapters: iOS has none, Android has
   * one. A fake without it behaves like IosAdapter — taps unguarded, nothing
   * queried, `dismissKeyboard` presses enter — whatever `platform` says: the
   * interact layer reads the capability, not the label. Tests of the guard
   * and of the Android dismissal attach one.
   */
  keyboard: FakeKeyboard | undefined;

  /** The in-tree model's sentence (DeviceAdapter.keyboardAdvice), unset until a test sets it — as on IosAdapter, which has one, and AndroidAdapter, which has none. */
  keyboardAdvice: string | undefined = undefined;

  /** Attach the oracle, optionally with its first answers; returns it for further scripting. */
  attachKeyboard(window: SoftKeyboard = { state: 'unknown' }, witness: KeyboardWitness = 'unknown'): FakeKeyboard {
    this.keyboard = new FakeKeyboard(window, witness);
    return this.keyboard;
  }

  /** The attached oracle, for a test that scripts it — the same object as `keyboard`, typed as present so a script needs no `!`. */
  get attachedKeyboard(): FakeKeyboard {
    if (this.keyboard === undefined) throw new Error('FakeAdapter: no keyboard oracle attached — call attachKeyboard() first');
    return this.keyboard;
  }

  /** Every key pressed, in order. */
  keys: Key[] = [];
  /**
   * Runs after the fake's own reaction to a key — for a test to move a node
   * (the re-layout an adjustResize activity does when the keyboard goes) or
   * to put the keyboard back (one that `back` does not hide).
   */
  onKey: ((key: Key, self: FakeAdapter) => void) | undefined;

  /**
   * Where `back` NAVIGATES when no keyboard is up, as on a device — the
   * hazard the keyboard guard's race ends in. Unset: back with no keyboard
   * does nothing (most tests have nowhere to go back to).
   */
  backTo: string | undefined;

  /** `back` hides a shown keyboard, as on a device; with none shown it navigates to `backTo` when that is set. */
  async pressKey(key: Key): Promise<void> {
    this.keys.push(key);
    if (key === 'back') {
      if (this.keyboard?.windowAnswers.current.state === 'shown') this.keyboard.windowAnswers.current = { state: 'hidden' };
      else if (this.backTo !== undefined) this.current = this.backTo;
    }
    this.onKey?.(key, this);
  }

  /** The live screen object, for a test's onKey/onTap to mutate (uiTree hands out snapshots). */
  live(): UiNode {
    return this.screens[this.current];
  }

  /** Last tapped textfield — typeText/clearText mutate its value like a real field. */
  focused: UiNode | undefined;

  noteDroppedTail(): void {
    this.droppedTails.push(this.typed.length);
  }

  async typeText(text: string): Promise<void> {
    this.typed.push(text);
    if (this.focused) this.focused.value = (this.focused.value ?? '') + text;
  }

  deletes: number[] = [];

  async clearText(count: number): Promise<void> {
    this.deletes.push(count);
    if (this.focused) {
      const remaining = (this.focused.value ?? '').slice(0, Math.max(0, (this.focused.value ?? '').length - count));
      this.focused.value = remaining === '' ? null : remaining;
    }
  }

  /**
   * Overrides what the "device" reports as its screen. Leave it unset and the
   * fake derives the size from the screen it is currently showing, so it
   * cannot contradict its own tree — production code COMPARES the two
   * (verify/scale.ts), and a fake that disagreed with itself would quietly
   * make every test exercise the mismatch note instead of the table under
   * test. A test that wants a mismatch must ask for one.
   */
  viewportSize: DeviceScreen | undefined;

  async viewport(): Promise<DeviceScreen> {
    if (this.viewportSize !== undefined) return this.viewportSize;
    const { width, height } = this.screens[this.current].rect;
    return { width, height };
  }

  /** The detail the next launches answer with (AppHolder's `unknown`: iOS's foreground wait), for the renderers' tests: a launch's text is its detail, verbatim. */
  launchDetail: string | undefined;

  async launch(appId: string, opts: LaunchOptions = {}): Promise<AppHolder> {
    this.launches.push({ appId, ...opts });
    return this.launchDetail === undefined ? { holder: 'none' } : { holder: 'unknown', wait: 'saw', app: appId, detail: this.launchDetail };
  }

  /** The links opened, with what they were opened with; `deepLinkAnswer` is what the next ones answer (default: no holder). */
  readonly deepLinks: { url: string; opts?: DeepLinkOptions }[] = [];
  deepLinkAnswer: AppHolder = { holder: 'none' };

  async openDeepLink(url: string, opts?: DeepLinkOptions): Promise<AppHolder> {
    this.deepLinks.push(opts === undefined ? { url } : { url, opts });
    return this.deepLinkAnswer;
  }

  async isAppRunning(): Promise<boolean> {
    return this.appRunning;
  }

  async screenshot(): Promise<Buffer> {
    this.screenshots.push(this.nextScreenshot);
    return this.nextScreenshot;
  }

  async logs(lastSeconds: number): Promise<string[]> {
    this.logReads.push(lastSeconds);
    return this.logLines;
  }

  disposed = 0;
  /** When set, dispose() returns this — models an adapter whose release is asynchronous (the iOS wda variant). */
  onDispose: (() => Promise<void>) | undefined;

  dispose(): void | Promise<void> {
    this.disposed++;
    return this.onDispose?.();
  }

  async install(_path: string): Promise<void> {}
  async terminate(): Promise<void> {}
  async longPress(): Promise<void> {}
  async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
    this.swipes.push({ from, to, ...(durationMs !== undefined && { durationMs }) });
  }
}

/**
 * One scripted source: a standing answer, a queue of answers for the NEXT
 * queries (for a state that changes between queries with no key pressed — a
 * stale window state clearing by itself; each one also becomes the standing
 * answer), and a count of how often it was asked (the cost the guard is
 * pinned to).
 */
export class ScriptedAnswer<T> {
  queue: T[] = [];
  queries = 0;
  constructor(public current: T) {}

  next(): T {
    this.queries++;
    const queued = this.queue.shift();
    if (queued !== undefined) this.current = queued;
    return this.current;
  }
}

/**
 * The fake's keyboard oracle: the two sources Android has, scripted alike —
 * the window state (with a frame) and the input method's own word.
 */
export class FakeKeyboard implements KeyboardOracle {
  /** What the "device" says about its soft keyboard — the window state. `unknown`: cannot tell. */
  readonly windowAnswers: ScriptedAnswer<SoftKeyboard>;
  /** The independent second opinion. `unknown` by default — "cannot tell" — so a test that does not set it gets the decision the window state alone makes. */
  readonly witnessAnswers: ScriptedAnswer<KeyboardWitness>;

  constructor(window: SoftKeyboard = { state: 'unknown' }, witness: KeyboardWitness = 'unknown') {
    this.windowAnswers = new ScriptedAnswer(window);
    this.witnessAnswers = new ScriptedAnswer(witness);
  }

  async state(): Promise<SoftKeyboard> {
    return this.windowAnswers.next();
  }

  async witness(): Promise<KeyboardWitness> {
    return this.witnessAnswers.next();
  }

  /**
   * The panels the keyboard's window covers beyond the band, as the adapter admitted them. Default: none, whole — what a
   * failed call answers, the band alone. Script one from a measured region with tests/helpers/android-dumps.ts#admitted,
   * so the platform's own rule stays in the test's path.
   */
  readonly panelsAnswers = new ScriptedAnswer<KeyboardPanels>({ panels: [], whole: true });

  async panels(_band: Rect): Promise<KeyboardPanels> {
    return this.panelsAnswers.next();
  }
}

/**
 * The guard's settle options, fast: `first` on ambiguity, a 200 ms budget, a 2 ms poll, eyes that see nothing (NO_EYES:
 * the verbs require them, A30).
 */
export const FAST = { ambiguous: 'first' as const, timeoutMs: 200, pollMs: 2, eyes: NO_EYES };

/**
 * One ordered log of everything the keyboard guard and dismissal do to the device — and ask of its keyboard oracle,
 * when it has one: `read`, `keyboard?`, `witness?`, `panels?`, `key:back`, `tap:x,y`.
 */
export function recorded(fake: FakeAdapter): string[] {
  const events: string[] = [];
  const wrap = <T extends object, K extends keyof T>(on: T, name: K, label: (...args: never[]) => string) => {
    const real = (on[name] as (...args: unknown[]) => Promise<unknown>).bind(on);
    (on as unknown as Record<string, unknown>)[name as string] = async (...args: unknown[]) => {
      events.push((label as (...a: unknown[]) => string)(...args));
      return real(...args);
    };
  };
  wrap(fake, 'uiTree', () => 'read');
  if (fake.keyboard !== undefined) {
    wrap(fake.keyboard, 'state', () => 'keyboard?');
    wrap(fake.keyboard, 'witness', () => 'witness?');
    wrap(fake.keyboard, 'panels', () => 'panels?');
  }
  wrap(fake, 'pressKey', (key: string) => `key:${key}`);
  wrap(fake, 'tap', (x: number, y: number) => `tap:${x},${y}`);
  return events;
}

/**
 * The measured iOS idb form field (docs/bugs/2026-10-08-ios-fill-unverified-
 * reports-filled-and-cleared.md, mp-native SWIFT payment): a `textfield`
 * holding the value with no label, and a sibling `text` node carrying the
 * floating label, both `identifier: "TextFieldWithComponentStyle"`, in points.
 * `value` set: the label has floated ABOVE the input (`{42,351,35,15}`) and a
 * tap on it focuses nothing. `value` null: the label lies over the empty
 * input, and the fake's tap — first sibling drawn under wins — focuses the
 * field, as measured ("that time the text did land").
 */
export function idbFloatingLabelFake(label: string, value: string | null): FakeAdapter {
  const id = 'TextFieldWithComponentStyle';
  const input: Rect = { x: 26, y: 366, width: 350, height: 30 };
  const labelRect: Rect = value === null ? { x: 42, y: 372, width: 120, height: 18 } : { x: 42, y: 351, width: 35, height: 15 };
  const fake = new FakeAdapter(
    {
      form: node({
        role: 'container',
        rect: { x: 0, y: 0, width: 402, height: 874 },
        children: [node({ role: 'textfield', identifier: id, value, rect: input }), node({ role: 'text', identifier: id, label, rect: labelRect })],
      }),
    },
    'form',
  );
  fake.platform = 'ios';
  fake.keyboard = undefined; // as IosAdapter: no oracle
  return fake;
}
