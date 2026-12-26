import { KEYBOARD_ROLE, type AppHolder, type DeviceAdapter, type DeviceScreen, type FocusedWindow, type Key, type KeyboardOracle, type KeyboardPanels, type KeyboardWitness, type DeepLinkOptions, type LaunchOptions, type Point, type Rect, type SideGestureInsets, type SoftKeyboard, type Stroke, type Termination, type TypingDelivery, type UiNode } from '../../src/adapters/types.js';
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

export const unwalkable = (n: UiNode, walked: string): UiNode =>
  Object.defineProperty(n, 'children', {
    get: () => {
      throw new Error(walked);
    },
  });

let nextY = 0;
export const resetLayout = () => {
  nextY = 0;
};
export const el = (partial: Partial<UiNode>): UiNode => {
  nextY += 20;
  return node({ rect: { x: 0, y: nextY, width: 100, height: 10 }, ...partial });
};

/**
 * The empty buffer makes any pixel read an out-of-range index, so a test that starts reading pixels fails instead of
 * measuring zeros.
 */
export const sizeOnlyPng = (width: number, height: number): RgbaImage => ({ width, height, data: Buffer.alloc(0) });

export const screen = (...children: UiNode[]): UiNode =>
  node({ role: 'container', rect: { x: 0, y: 0, width: 1000, height: 2000 }, children });

export const IOS_LOGIN_BAND: Rect = { x: 0, y: 539, width: 402, height: 335 };

export const bandNode = (band: Rect = IOS_LOGIN_BAND): UiNode =>
  node({ role: KEYBOARD_ROLE, rect: { ...band }, children: [node({ role: 'container', rect: { x: 0, y: 583, width: 402, height: 233 } })] });

export const dropBand = (live: UiNode): void => {
  live.children = live.children.filter((c) => c.role !== KEYBOARD_ROLE);
};

export const hidesKeyboardOn =
  (id: string): FakeAdapter['onTap'] =>
  (tapped, self) => {
    if (tapped === id) dropBand(self.live());
  };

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
  fake.keyboard = undefined;
  fake.keyboardAdvice = keyboardAdvice;
  return fake;
}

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

export const FAKE_TYPEABLE: Typeable = { refuses: NOT_PRINTABLE_ASCII, says: 'the fake types only printable ASCII (U+0020–U+007E)', otherPath: 'The fake has no other typing path.' };

export const PERMISSIVE: Typeable = { refuses: /(?!)/u, says: 'the fake types anything', otherPath: 'The fake has no other typing path.' };

export class FakeAdapter implements DeviceAdapter {
  platform: 'android' | 'ios' = 'android';
  typingDelivery: TypingDelivery = 'on-return';
  typeable: Typeable = FAKE_TYPEABLE;
  settleCadenceMs?: number;
  droppedTails: number[] = [];
  current: string;
  taps: string[] = [];
  typed: string[] = [];
  launches: ({ appId: string } & LaunchOptions)[] = [];
  appRunning = true;
  swipes: (Stroke & { durationMs?: number })[] = [];
  screenshots: Buffer[] = [];
  /** Not empty: the capture refuses a screenshot of 0 bytes. */
  nextScreenshot: Buffer = Buffer.from('fake:screen');
  logLines: string[] = [];
  readonly logReads: number[] = [];
  focusedWindow?: () => Promise<FocusedWindow>;
  sideGestureInsets?: (stroke: Stroke) => Promise<SideGestureInsets | undefined>;

  constructor(
    private screens: Record<string, UiNode>,
    start: string,
    public onTap: (id: string, self: FakeAdapter) => void = () => {},
  ) {
    this.current = start;
  }

  async uiTree(_opts?: Parameters<DeviceAdapter['uiTree']>[0]): Promise<UiNode> {
    // A snapshot, as both real adapters return: the live screen would let a later `tap` rewrite what an earlier read
    // saw.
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
    const target = hit(this.screens[this.current]);
    if (!target?.identifier) throw new Error(`FakeAdapter: nothing tappable at (${x},${y})`);
    this.taps.push(target.identifier);
    this.tapPoints.push({ x, y });
    this.focused = target.role === 'textfield' ? target : undefined;
    this.onTap(target.identifier, this);
  }

  tapPoints: { x: number; y: number }[] = [];

  keyboard: FakeKeyboard | undefined;

  keyboardAdvice: string | undefined = undefined;

  attachKeyboard(window: SoftKeyboard = { state: 'unknown' }, witness: KeyboardWitness = 'unknown'): FakeKeyboard {
    this.keyboard = new FakeKeyboard(window, witness);
    return this.keyboard;
  }

  get attachedKeyboard(): FakeKeyboard {
    if (this.keyboard === undefined) throw new Error('FakeAdapter: no keyboard oracle attached — call attachKeyboard() first');
    return this.keyboard;
  }

  keys: Key[] = [];
  onKey: ((key: Key, self: FakeAdapter) => void) | undefined;

  backTo: string | undefined;

  async pressKey(key: Key): Promise<void> {
    this.keys.push(key);
    if (key === 'back') {
      if (this.keyboard?.windowAnswers.current.state === 'shown') this.keyboard.windowAnswers.current = { state: 'hidden' };
      else if (this.backTo !== undefined) this.current = this.backTo;
    }
    this.onKey?.(key, this);
  }

  live(): UiNode {
    return this.screens[this.current];
  }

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

  /** Unset, the size is derived from the screen shown, so the fake cannot contradict its own tree. */
  viewportSize: DeviceScreen | undefined;

  async viewport(): Promise<DeviceScreen> {
    if (this.viewportSize !== undefined) return this.viewportSize;
    const { width, height } = this.screens[this.current].rect;
    return { width, height };
  }

  launchDetail: string | undefined;

  async launch(appId: string, { onWiped, ...opts }: LaunchOptions = {}): Promise<AppHolder> {
    this.launches.push({ appId, ...opts });
    if (opts.clearState === true) onWiped?.();
    return this.launchDetail === undefined ? { holder: 'none' } : { holder: 'unknown', wait: 'saw', app: appId, detail: this.launchDetail };
  }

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
  onDispose: (() => Promise<void>) | undefined;

  dispose(): void | Promise<void> {
    this.disposed++;
    return this.onDispose?.();
  }

  async install(_path: string): Promise<void> {}
  async terminate(): Promise<Termination> {
    return 'sent';
  }
  async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
    this.swipes.push({ from, to, ...(durationMs !== undefined && { durationMs }) });
  }
}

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

export class FakeKeyboard implements KeyboardOracle {
  readonly windowAnswers: ScriptedAnswer<SoftKeyboard>;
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

  readonly panelsAnswers = new ScriptedAnswer<KeyboardPanels>({ panels: [], whole: true });

  async panels(_band: Rect): Promise<KeyboardPanels> {
    return this.panelsAnswers.next();
  }
}

export const FAST = { ambiguous: 'first' as const, timeoutMs: 200, pollMs: 2, eyes: NO_EYES };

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
 * As measured on iOS: docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md. With a value the label
 * floats above the input and a tap on it focuses nothing; with none it lies over the input and a tap focuses the field.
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
  fake.keyboard = undefined;
  return fake;
}

export const NULL_ROOT = 'uiautomator dump returned no XML: ERROR: null root node returned by UiTestAutomationBridge.';

export const failingTree = (fake: FakeAdapter, failures: number) => {
  const orig = fake.uiTree.bind(fake);
  let remaining = failures;
  fake.uiTree = async () => {
    if (remaining-- > 0) throw new Error(NULL_ROOT);
    return orig();
  };
};

export function formFake(amountValue: string | null = null) {
  resetLayout();
  return new FakeAdapter(
    {
      form: screen(
        el({ role: 'textfield', identifier: 'amount_input', value: amountValue }),
        el({ role: 'button', identifier: 'submit_button' }),
      ),
    },
    'form',
  );
}
