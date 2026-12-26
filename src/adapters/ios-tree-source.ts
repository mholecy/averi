import { exec as defaultExec, ExecError, type ExecFn } from './exec.js';
import { runIdb } from './idb.js';
import { rebootSimulatorAdvice } from './simulator-reboot.js';
import { formatSeconds } from '../util/duration.js';
import { attachFieldErrors } from './field-errors.js';
import { IOS_ROLE_MAP, normalizeIosElement, type IosTreeSourceKind, type IosTreeSourceSetting } from './ios-node.js';
import { WdaTreeSource } from './wda-tree-source.js';
import { AutoTreeSource } from './auto-tree-source.js';
import type { WdaServerOptions } from './wda.js';
import type { IdbHelper } from './idb-helper.js';
import { PersistentReadError, rectArea, rectIntersection, zeroRect, type Rect, type SystemAlert, type TreeSourceFallback, type UiNode } from './types.js';
import { alertShapeInIdb } from './ios-system-alert.js';
import { countOf } from '../util/count.js';
import { IDB_TYPEABLE, idbTypingRefusal } from './ios-typing.js';
import type { Typeable } from './typeable.js';

/** Bound to one concrete simulator: idb rejects simctl's `booted` alias, and xcodebuild's -destination needs a UDID. */
export interface IosTreeSource {
  /** Under `auto` it is `idb` until WebDriverAgent is chosen. */
  readonly kind: IosTreeSourceKind;
  readonly fallback?: TreeSourceFallback;
  /**
   * Set only from a measurement of this source (docs/adr/0040-the-settle-cadence-is-the-tree-sources.md); absent means
   * unmeasured.
   */
  readonly settleCadenceMs?: number;
  read(): Promise<UiNode>;
  /** Awaited before a launch touches the app. Rejects only where a read would fail for the same reason (ADR 0046). */
  startBeforeLaunch?(bundleId: string): Promise<void>;
  applicationLabel(): Promise<ApplicationLabel>;
  /**
   * One short read, never a start or a restart. Absent on idb, whose label read carries the alert's shape
   * (`candidate`).
   */
  systemAlert?(): Promise<SystemAlert | undefined>;
  readonly typeable: Typeable;
  /** Takes only texts idb cannot type: types the text whole, or refuses it with nothing sent. */
  typeWide(text: string): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * `label` is never trimmed: SpringBoard's is a single space. `unlabelled`: the read cannot say. `declined`: the source
 * did not read at all.
 */
export type ApplicationLabel =
  | { kind: 'label'; label: string; candidate?: SystemAlert }
  | { kind: 'bundle'; bundleId: string }
  | { kind: 'unlabelled' }
  | { kind: 'declined' };

export type IosTreeSourceDeps = Omit<WdaServerOptions, 'udid'> & {
  idbHelper?: IdbHelper;
};

const idbSource = (udid: string, deps: IosTreeSourceDeps): IdbTreeSource =>
  new IdbTreeSource({ udid, exec: deps.exec, helper: deps.idbHelper });
const wdaSource = (udid: string, { idbHelper: _idb, ...deps }: IosTreeSourceDeps): WdaTreeSource =>
  new WdaTreeSource({ ...deps, udid });

const constructors: Record<IosTreeSourceSetting, (udid: string, deps: IosTreeSourceDeps) => IosTreeSource> = {
  idb: idbSource,
  wda: wdaSource,
  auto: (udid, deps) => new AutoTreeSource({ wda: wdaSource(udid, deps), idb: idbSource(udid, deps) }),
};

export function createIosTreeSource(
  setting: IosTreeSourceSetting,
  udid: string,
  deps: IosTreeSourceDeps = {},
): IosTreeSource {
  return constructors[setting](udid, deps);
}

interface IdbElement {
  type?: string;
  AXLabel?: string | null;
  AXUniqueId?: string | null;
  AXValue?: string | null;
  frame?: Rect;
  traits?: string[] | null;
  subrole?: string | null;
  enabled?: boolean | null;
}

/**
 * idb lists elements flat; the synthetic root stays 0x0 because ui-tree/geometry.ts infers the screen size from the
 * children.
 */
export function parseIdbDescribeAll(json: string): UiNode {
  return idbTree(idbElements(json));
}

function idbElements(json: string): IdbElement[] {
  const elements = JSON.parse(json) as IdbElement[];
  if (!Array.isArray(elements)) throw new Error('idb describe-all did not return an array');
  return elements;
}

/** idb lists in reading order, not draw order (docs/adr/0015-flat-list-reading-order-break.md). */
export function markIdbDialect<T extends UiNode>(tree: T): T {
  tree.flatList = true;
  tree.readingOrder = true;
  return tree;
}

function idbTree(elements: IdbElement[]): UiNode {
  const backdrop = backdropOf(elements);
  const children: UiNode[] = elements.map((el, i) => {
    const node = normalizeIosElement(
      { type: el.type, label: el.AXLabel, identifier: el.AXUniqueId, value: el.AXValue, rect: el.frame },
      IOS_ROLE_MAP,
      [],
    );
    if (idbSpinner(el)) node.role = 'progress';
    if (el.traits?.includes('Header') === true) node.heading = true;
    // Strictly `false`: a payload without the key says nothing.
    if (el.enabled === false) node.disabled = true;
    const secure = idbSecure(el);
    if (secure !== undefined) node.secure = secure;
    if (i === backdrop) node.presentation = 'backdrop';
    return node;
  });
  attachFieldErrors(children);
  return markIdbDialect({
    role: 'container',
    label: null,
    identifier: null,
    value: null,
    rect: zeroRect(),
    children,
    ...(listsPresentedLayer(elements) && { presentation: 'screen' as const }),
  });
}

/** In points a side: twice the 20 the lab's UIKit and React Native spinners measure. */
const TRAITLESS_SPINNER_MAX_PT = 40;

const spinnerSide = (side: number | undefined): boolean =>
  side !== undefined && side > 0 && side <= TRAITLESS_SPINNER_MAX_PT;

/**
 * idb names no progress type: SwiftUI's spinner has the `UpdatesFrequently` trait, UIKit's and React Native's the value
 * '1' and the lone trait `Scrollable`. The keyboard and a React Native Pressable list almost alike, so every test here
 * is needed (ADR 0033).
 */
function idbSpinner(el: IdbElement): boolean {
  if (el.type !== 'GenericElement') return false;
  const traits = el.traits ?? [];
  if (traits.includes('UpdatesFrequently')) return true;
  return (
    el.AXValue === '1' && traits.length === 1 && traits[0] === 'Scrollable' &&
    spinnerSide(el.frame?.width) && spinnerSide(el.frame?.height)
  );
}

/**
 * idb types a secure field `TextField`; only its traits or its subrole tell. Without printed traits nothing is known.
 */
function idbSecure(el: IdbElement): boolean | undefined {
  if (el.type !== 'TextField' && el.type !== 'TextView') return undefined;
  if (el.traits?.includes('SecureTextField') === true || el.subrole === 'AXSecureTextField') return true;
  return Array.isArray(el.traits) ? false : undefined;
}

/** UIKit's identifier for the dimming view under a sheet or a popover. */
const DISMISS_REGION = 'PopoverDismissRegion';

/**
 * idb lists a presented sheet alone, nothing of the screen beneath. A presentation without a dimming view (a
 * full-screen sheet) is not recognised (ADR 0018).
 */
function listsPresentedLayer(elements: readonly IdbElement[]): boolean {
  const app = appFrame(elements);
  if (app === undefined) return false;
  return elements.some((el) => el.AXUniqueId === DISMISS_REGION && el.frame !== undefined && coversWhole(el.frame, app));
}

/**
 * idb lists a SwiftUI menu's dimmed backdrop as a bare full-screen GenericElement; what it lists after that is covered.
 * Any label, id or value means content instead (ADR 0018).
 */
function backdropOf(elements: readonly IdbElement[]): number | undefined {
  const app = appFrame(elements);
  if (app === undefined) return undefined;
  const i = elements.findIndex(
    (el, at) => at > 0 && el.type === 'GenericElement' && !el.AXLabel && !el.AXUniqueId && !el.AXValue && el.frame !== undefined && coversWhole(el.frame, app),
  );
  return i < 0 ? undefined : i;
}

const appFrame = (elements: readonly IdbElement[]): Rect | undefined => {
  const app = elements.find((el) => el.type === 'Application')?.frame;
  return app === undefined || rectArea(app) === 0 ? undefined : app;
};

const coversWhole = (frame: Rect, whole: Rect): boolean => {
  const on = rectIntersection(frame, whole);
  return on !== undefined && rectArea(on) === rectArea(whole);
};

/**
 * idb can answer an empty tree for minutes on a rendered screen; read as a tree, every `absent` check would pass on it.
 * A full-frame Application alone is a normal launch transient and stays a tree.
 * docs/bugs/2026-10-06-ios-idb-empty-tree-persists-on-pin-screen.md
 */
export class IdbEmptyTreeError extends Error {
  readonly udid: string;
  readonly types: readonly (string | undefined)[];
  /** Set on a re-read's error: ms after the first empty read. */
  readonly reread?: number;

  constructor(udid: string, types: readonly (string | undefined)[], opts: { reread?: number } = {}) {
    // The cause on the first line, the advice after a newline: traces quote only the first line.
    super(
      `idb returned an empty accessibility tree (${describeEmptyPayload(types)})\n` +
        (opts.reread === undefined
          ? ''
          : `The read was retried once after ${formatSeconds(opts.reread)} and was still empty; a healthy idb had a tree with area ` +
            'by +1 s on 10 of 10 measured launches, so the rest of this applies (a first render slower than that on ' +
            'a loaded host is unmeasured: if launch_app returned under about two seconds ago, one more read settles it). ') +
        'The app may still be rendered: idb can stay stuck like this for minutes on a rendered screen. ' +
        'Compare with screenshot; if the screen is rendered, the tree source is stuck, not the app. ' +
        'The measured trigger is an earlier WebDriverAgent session on this simulator (e.g. treeSource: wda; ' +
        'likely any XCTest-based driver): every app launched after it starts with an empty idb tree. ' +
        'averi re-enables accessibility automation before each launch, but only a NEW app process picks it up: ' +
        'terminate the app and launch it again through averi (terminate_app, then launch_app) — a launch_app on the ' +
        `running app keeps the same stuck process; if that does not clear it, ${rebootSimulatorAdvice(udid)}; ` +
        'app.ios.treeSource: wda in averi.yaml reads the tree through WebDriverAgent instead',
    );
    this.name = 'IdbEmptyTreeError';
    this.udid = udid;
    this.types = types;
    this.reread = opts.reread;
  }
}

const describeEmptyPayload = (types: readonly (string | undefined)[]): string => {
  if (types.length === 0) return 'an empty list';
  if (types.length === 1 && types[0] === 'Application') return 'only a 0×0 Application';
  return `${countOf(types.length, 'element')}, none with any area`;
};

/**
 * An accessibility query too soon after a boot wedges the service until the next reboot; nothing less cured it, so
 * polls must not retry.
 * The first line must say that alone: one-line quotes keep only it.
 */
export class IdbNoFrontmostError extends PersistentReadError {
  readonly udid: string;

  constructor(udid: string, opts: { cause?: unknown } = {}) {
    super(
      "idb cannot read the UI tree: the simulator's accessibility service named no frontmost application — " +
        'it stays so until the simulator reboots, and averi does not retry the read\n' +
        'Measured 2026-10-31 on a lab simulator (9 reboots): an accessibility query made too soon after a boot ' +
        '(idb_companion started as the boot completed) leaves the accessibility service like this ' +
        'for every read after it; re-fronting the app (launch_app on the running app), ' +
        'terminate_app then launch_app, a new idb_companion and ' +
        `30 s more of waiting each cured it 0 of 5 times. To cure it, ${rebootSimulatorAdvice(udid)}, ` +
        `wait until the boot completes (\`xcrun simctl bootstatus ${udid} -b\`) ` +
        'and start idb_companion a few seconds after that (3 s measured: 0 of 3 wedged); ' +
        'or set app.ios.treeSource: wda in averi.yaml to read the tree through WebDriverAgent instead',
      opts.cause === undefined ? undefined : { cause: opts.cause },
    );
    this.name = 'IdbNoFrontmostError';
    this.udid = udid;
  }
}

const NO_FRONTMOST = /accessibility service named no frontmost application/i;

export const DESCRIBE_ALL_TIMEOUT_MS = 15_000;

/** The least cadence with no wrong settle in the measured trials (ADR 0040). Change only from a new measurement. */
export const IDB_SETTLE_CADENCE_MS = 300;

export class IdbTreeSource implements IosTreeSource {
  readonly kind = 'idb' as const;
  readonly settleCadenceMs = IDB_SETTLE_CADENCE_MS;
  readonly typeable = IDB_TYPEABLE;
  private readonly udid: string;
  private readonly exec: ExecFn;
  /** Borrowed: the IosAdapter owns and disposes it. */
  private readonly helper: IdbHelper | undefined;

  constructor(opts: { udid: string; exec?: ExecFn; helper?: IdbHelper }) {
    this.udid = opts.udid;
    this.exec = opts.exec ?? defaultExec;
    this.helper = opts.helper;
  }

  async read(): Promise<UiNode> {
    return (await this.readOnce()).tree;
  }

  async applicationLabel(): Promise<ApplicationLabel> {
    const { elements } = await this.readOnce();
    const label = elements.find((el) => el.type === 'Application')?.AXLabel;
    if (label === undefined || label === null || label === '') return { kind: 'unlabelled' };
    const candidate = alertShapeInIdb(elements);
    return candidate === undefined ? { kind: 'label', label } : { kind: 'label', label, candidate };
  }

  private async readOnce(): Promise<{ elements: IdbElement[]; tree: UiNode }> {
    let stdout: Buffer;
    try {
      ({ stdout } = await runIdb(this.exec, this.udid, ['ui', 'describe-all', '--json'], {
        timeoutMs: DESCRIBE_ALL_TIMEOUT_MS,
        helper: this.helper,
      }));
    } catch (e) {
      if (!(e instanceof ExecError)) throw e;
      if (!e.timedOut && NO_FRONTMOST.test(e.stderr)) throw new IdbNoFrontmostError(this.udid, { cause: e });
      // The cause first: one-line quotes take the first line, and exec's is the argv.
      throw new Error(e.causeFirst(), { cause: e });
    }
    const elements = idbElements(stdout.toString('utf8'));
    const tree = idbTree(elements);
    if (!tree.children.some((el) => rectArea(el.rect) > 0)) throw new IdbEmptyTreeError(this.udid, elements.map((el) => el.type));
    return { elements, tree };
  }

  typeWide(text: string): Promise<void> {
    return Promise.reject(new Error(idbTypingRefusal(text)));
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}
