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

/**
 * The iOS tree-source seam. `simctl` cannot read the accessibility tree,
 * so IosAdapter reads it through one of two backends:
 * `idb ui describe-all` (a FLAT list of AX elements) or WebDriverAgent's
 * `/source` (the NESTED XCUIElement tree that still carries the React Native
 * host-view identifiers idb drops — docs/plans/ios-wda-tree-source.md).
 * Two real adapters behind one interface, and `auto` (AutoTreeSource) choosing one of them per adapter, is what makes
 * this a seam and not a flag.
 *
 * At its core three methods. `read()` returns a fresh normalized tree per call (the layers above mutate nodes —
 * field-error pairing writes `error` — so no source may hand out a cached graph). `applicationLabel()` answers the
 * one question the normalized tree cannot — which app a read is of (its doc below). `dispose()` releases whatever the
 * source started; it is awaited by the process shutdown, so it resolves when the resource is gone, not when the
 * release was queued (the WDA source stops its WebDriverAgent and waits for the port to go quiet). Every source is
 * bound to ONE concrete simulator at construction: idb rejects simctl's `booted` alias and WDA needs a UDID for
 * `xcodebuild -destination`, so the alias is resolved by whoever constructs the source — the registry, which only
 * ever binds concrete device ids.
 *
 * Beside the tree read the seam holds what follows from which backend reads it, so that IosAdapter asks the source
 * and never decides by backend: the source's lifecycle (`startBeforeLaunch`, whose failure the source words;
 * `dispose`), its fallback (`fallback`, `auto`'s), the text it types beyond idb (`typeable`, `typeWide`: WDA's
 * `/wda/keys`, on the WebDriverAgent it already owns; the others refuse), its measured settle cadence
 * (`settleCadenceMs`), and one short read for iOS's system alert (`systemAlert`, WDA's). Taps, idb's typing, install
 * and launch stay on idb/simctl whichever source is configured (plan, decision 4): WDA frames are points, the same
 * units idb rects use, so the coordinates agree.
 */
export interface IosTreeSource {
  /**
   * The kind of backend that answers this source's reads now: fixed for idb and wda; under `auto` (auto-tree-source.ts)
   * `wda` once WebDriverAgent was chosen, else `idb` — the source that answers its label reads before the choice and
   * all its reads after a fallback. No reader above the adapter dispatches on it: a tree says its own source by its
   * marks (UiNode.flatList, idb's), read through ui-tree/dialect.ts#dialectOf. The adapter's screenshots do not follow
   * it (ios.ts#screenshotVia).
   */
  readonly kind: IosTreeSourceKind;
  /**
   * Set once this source fell back from the backend it was asked for — only `auto` whose WebDriverAgent did not come
   * up (AutoTreeSource, A41a); its `note` is the line every claiming reply carries (DeviceAdapter.fallback, which
   * IosAdapter forwards). Absent on idb and wda: a configured source says nothing.
   */
  readonly fallback?: TreeSourceFallback;
  /**
   * The cadence at which two of this source's reads may prove an element holds still (types.ts#DeviceAdapter.
   * settleCadenceMs, which IosAdapter forwards; docs/adr/0040-the-settle-cadence-is-the-tree-sources.md). The SOURCE's
   * fact, not the kind's: it is where inside a read the snapshot falls. Set only from a measurement of this source
   * (idb: IDB_SETTLE_CADENCE_MS; WDA's /source: wda-tree-source.ts#WDA_SETTLE_CADENCE_MS, A41b). Absent: unmeasured,
   * and the settle runs at its default 500 (the differential harness's recorded source).
   */
  readonly settleCadenceMs?: number;
  read(): Promise<UiNode>;
  /**
   * Does what this source's first read would otherwise start, before the launch of `bundleId`, and resolves when that
   * is done — or decides to start nothing (the implementations say when). Rejects only where a read would fail for the
   * same reason, with an error the launch passes on as it is: the source words it (WdaTreeSource's names the bundle and
   * says nothing was wiped or launched; a release is the released error). Awaited by IosAdapter.launch before it
   * touches the app (ADR 0046's A41d amendment). Absent on idb and on the recorded source: nothing to start.
   */
  startBeforeLaunch?(bundleId: string): Promise<void>;
  /**
   * Which app a fresh read is OF. idb: the label of the payload's
   * `Application` element — its display name ("Skeleton Internal",
   * "Contacts"), or `' '` for SpringBoard. WDA: the bundle id
   * of its active app, the app its sessionless `/source` reads (D48;
   * wda-tree-source.ts), once its WebDriverAgent is up. Never asked by a
   * reader of the tree: the normalized tree keeps no element types
   * (idb's Application is a plain `other`), so the question is answered by
   * the source that has the answer. The answers are ApplicationLabel's.
   * Throws as `read()` throws; one device call per call — except a
   * `declined` answer, which calls nothing.
   */
  applicationLabel(): Promise<ApplicationLabel>;
  /**
   * iOS's system alert in one SHORT read, for the foreground wait at its bound (a link's, D54; a launch's, D56) —
   * WDA's only (WdaTreeSource: one `/source` under its own budget, never a start or a restart; undefined while WDA is
   * not up). Absent on idb, whose label reads already carry the alert's shape (`candidate`).
   */
  systemAlert?(): Promise<SystemAlert | undefined>;
  /**
   * What an IosAdapter over this source types (DeviceAdapter.typeable, ios-typing.ts, ADR 0037's D43 amendment) — the
   * source's fact, since only WebDriverAgent's types beyond idb: WDA_TYPEABLE on WDA; IDB_TYPEABLE on idb and on the
   * differential harness's recorded source (of kind `wda` too, typing nothing); under `auto` WDA's until a fallback,
   * then idb's with the claim note's line on every refusal (AutoTreeSource).
   */
  readonly typeable: Typeable;
  /**
   * Types a text idb cannot type (ios-typing.ts#typingPathOf: IosAdapter.typeText sends this source every such text,
   * whole, and no other) into whatever holds keyboard focus — or refuses it, nothing sent. WDA types it (WdaTreeSource:
   * `POST /session/:id/wda/keys`, D43); idb and the recorded source refuse it in idb's words
   * (ios-typing.ts#idbTypingRefusal); `auto` makes its choice and hands it to WDA, or after a fallback refuses it so
   * too, by its fallen-back set, whose note ends the refusal.
   */
  typeWide(text: string): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * IosTreeSource.applicationLabel's answer — a tagged union, not
 * `string | null | undefined`: the two absences mean different things, and
 * only a comment would tell them apart.
 *
 * - `label`: the Application element's label as read — SpringBoard's `' '`
 *   included, never trimmed (the caller names it). On SpringBoard's, from
 *   idb, also `candidate` (D54) when that same read has the shape of iOS's
 *   system alert (ios-system-alert.ts#alertShapeInIdb) — plain data, no
 *   device call; whether its title asks to open a link is the caller's to
 *   judge, with the app's names it holds (ios-foreground.ts; a launch's wait
 *   judges it too, D56).
 * - `unlabelled`: the read cannot say — it lists no Application element, or
 *   one whose label is missing or empty (both unmeasured; the launch's wait
 *   reads on, and says it could not check if nothing better follows).
 * - `bundle`: the bundle id of the app the source reads — an exact answer,
 *   no display name (WdaTreeSource, from WDA's active app; D48). The
 *   launch's wait matches it against the launched bundle, no appinfo.
 * - `declined`: the source does not ask now (WdaTreeSource before its
 *   WebDriverAgent is up, which says why) and read nothing; the launch's
 *   wait then waits for nothing and says nothing.
 */
export type ApplicationLabel =
  | { kind: 'label'; label: string; candidate?: SystemAlert }
  | { kind: 'bundle'; bundleId: string }
  | { kind: 'unlabelled' }
  | { kind: 'declined' };

/**
 * The seams the two sources already take, for a caller that has fakes: idb
 * needs only `exec`; wda takes WdaServer's own injectable fetch, spawn, exec
 * and DerivedData. One optional object, never a DI layer — the registry
 * passes none and gets the real backends.
 */
export type IosTreeSourceDeps = Omit<WdaServerOptions, 'udid'> & {
  /** The simulator's idb helper (D7a, idb-helper.ts), shared with the IosAdapter — idb's alone; wda ignores it. */
  idbHelper?: IdbHelper;
};

/**
 * The adapter for a configured setting, bound to one simulator. Lives with the
 * seam, not in the registry: which backend serves a setting is adapter knowledge
 * (ARCHITECTURE §2, §3).
 * A Record over the setting, so a new one without a constructor is a compile
 * error here — not a runtime default somewhere above. `auto` (A41a) is both
 * sources, of which its first read keeps one.
 */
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

// --- idb adapter at the seam ---

interface IdbElement {
  type?: string;
  AXLabel?: string | null;
  AXUniqueId?: string | null;
  AXValue?: string | null;
  frame?: Rect;
  /**
   * idb's accessibility traits (`["StaticText", "Header", "Scrollable"]`): read for `Header` (UiNode.heading),
   * `SecureTextField` (idbSecure) and `UpdatesFrequently` or a lone `Scrollable` (idbSpinner).
   */
  traits?: string[] | null;
  /** idb's AX subrole — `AXSecureTextField` on a secure field (UiNode.secure), null elsewhere in the lab's captures. */
  subrole?: string | null;
  /**
   * idb's enabled state, a JSON boolean on every element of a full capture — UiNode.disabled. `true` is the usual
   * reading; `false` is captured on the lab's disabled controls — SwiftUI's `.disabled(true)` Button and a UIKit
   * UIButton (tests/fixtures/truth/ios-iphone17-ios27/open-disabled.idb.json, the `NotEnabled` trait beside it) and a
   * React Native Pressable `disabled` (tests/fixtures/truth/ios-rn-iphone17-ios27/rn-disabled.idb.json).
   */
  enabled?: boolean | null;
}

/**
 * `idb ui describe-all --json` returns a FLAT array of elements, not a tree —
 * normalize under a synthetic root with all elements as direct children,
 * marked with idb's dialect (`markIdbDialect`). (ui-tree/geometry.ts relies on that root
 * being 0x0: it infers the screen size from the children, never from a
 * wrapper.)
 */
export function parseIdbDescribeAll(json: string): UiNode {
  return idbTree(idbElements(json));
}

/** The raw element list — kept apart from the tree so `IdbTreeSource.read` can name an empty payload's types without a second parse. */
function idbElements(json: string): IdbElement[] {
  const elements = JSON.parse(json) as IdbElement[];
  if (!Array.isArray(elements)) throw new Error('idb describe-all did not return an array');
  return elements;
}

/**
 * The idb source's dialect, marked on its flat list's root: a flat list (UiNode.flatList: ui-tree/dialect.ts#dialectOf
 * reads it, and lists who asks) listed in READING order, not draw order (UiNode.readingOrder,
 * docs/adr/0015-flat-list-reading-order-break.md). THE marks: the parser sets them on every tree, and an idb
 * `ui_snapshot` capture that lacks them (older captures do) is given them with this
 * (scripts/differential/recorded-source.ts), so it is judged as the live source's tree. Returns `tree`.
 */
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
    // Strictly `false` (types.ts#UiNode.disabled): a trimmed or older payload without the key stays unknown.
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

/**
 * The largest side, in points, of a spinner idb spells without `UpdatesFrequently` (idbSpinner's second spelling): the
 * lab's UIKit and React Native spinners measure 20 a side, so twice that.
 */
const TRAITLESS_SPINNER_MAX_PT = 40;

/** A side of a trait-less spinner: some extent, at most TRAITLESS_SPINNER_MAX_PT. */
const spinnerSide = (side: number | undefined): boolean =>
  side !== undefined && side > 0 && side <= TRAITLESS_SPINNER_MAX_PT;

/**
 * Whether the element is idb's spelling of a SPINNER (backlog D50, ADR 0033's D50 sub-bullet and its section "idb's
 * spinners measured"). idb names no progress type: every spinner the lab has shown lists as a `GenericElement` valued
 * `'1'`, in one of two spellings, each read here.
 * - With the `UpdatesFrequently` trait: SwiftUI's `ProgressView()`, labelled or not
 *   (docs/truth/live-records/ios-idb-held-no-spinner-describe-all-d30-1.json, traits `["UpdatesFrequently","Scrollable"]`,
 *   20×20; tests/fixtures/truth/ios-iphone17-ios27/held-spinners.idb.json's `swiftui` and `labelled`, the latter 61×47).
 *   No value test and no size test on this spelling: a stopped or older one may read `'0'` or a word.
 * - Without it: a UIKit UIActivityIndicatorView and React Native's <ActivityIndicator> (held-spinners.idb.json's
 *   `uikit`; tests/fixtures/truth/ios-rn-iphone17-ios27/rn-spinner.idb.json) list valued `'1'` with the one trait
 *   `Scrollable`, 20×20 — so that, at most TRAITLESS_SPINNER_MAX_PT a side and with area, reads as one too.
 * No label test on either: idb gives UIKit's spinner a label of its own ("In progress", localised), and a labelled one
 * is a spinner still. So it reads `progress` — screen-identity.ts#showsProgress stops a hold on it, and bare-tree.ts counts
 * it as decoration when unlabelled, as content when labelled — as WDA's `ActivityIndicator` does (D27). Here, not in
 * the shared IOS_ROLE_MAP: the rule reads traits, which WDA does not print. What narrows it: `GenericElement` alone is
 * too wide (the keyboard's unlabelled `["Scrollable","Spacer"]` element, 402×284, would read as loading on every
 * keyboard-up screen); the trait alone is too wide (a `StaticText` clock or timer carries it); without the trait, the
 * value, the lone trait and the size each are needed (a React Native Pressable lists as an unvalued `GenericElement`
 * with `Scrollable`, tests/fixtures/truth/ios-rn-iphone17-ios27/rn-disabled.idb.json). An UNVALUED spinner with the
 * trait is re-roled too and, not an unlabelled, unvalued structural leaf, covers its rect in ui-tree/draw-order.ts (as
 * WDA's does): a tap under it reads covered — the safe direction.
 * Residuals, stated (ADR 0033's section "idb's spinners measured"): a trait-less spinner larger than
 * TRAITLESS_SPINNER_MAX_PT, or a stopped one whose value is not `'1'`, stays `other`; a small valued element of the
 * same shape (a React Native badge reading "1") reads as loading, and so does an app-made live element carrying the
 * trait (a custom counter) — the safe direction, bounded by `ensureTimeoutMs` / `maxSwipes`; both spellings measured
 * on one simulator, one iOS (27.0).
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
 * Whether idb marks the element a SECURE field (types.ts#UiNode.secure). idb types the lab's PIN `TextField`, like
 * the plain fields (tests/fixtures/truth/ios-iphone17-ios27/form-basic.idb.json); what tells it apart is its traits
 * (`SecureTextField`) and its subrole (`AXSecureTextField`). On a `TextField` or `TextView` only: either says true;
 * one whose traits were printed and that says neither is plain; without traits — an idb that did not print them —
 * nothing is known, and nothing is of any other type (an input-like `other` stays unknown, and so does a
 * `SearchField`, an input of a type this does not read). idb types mp-native's search field `TextField`
 * (tests/fixtures/idb-modal-listed-before-content.json, `accounts.detail.search_field`, printed without traits;
 * docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md), so it is read here as any `TextField`;
 * `SearchField` is WDA's type for that field (tests/fixtures/wda-capture-account-detail-bar-shown.json).
 *
 * A secure field's `AXValue` with no bullet was its placeholder in every state measured (iOS 27.0,
 * docs/truth/live-records/ios-measure/a192), but no attribute names it one, and a password iOS suggests, one shown by a
 * toggle and an app's own accessibility value were not measured. So no `placeholder` is set here, and the reading stays
 * masked (ui-tree/masked-value.ts#isSecureReadingWithNoBullet; ADR 0043, the A192 amendment). WDA names it.
 */
function idbSecure(el: IdbElement): boolean | undefined {
  if (el.type !== 'TextField' && el.type !== 'TextView') return undefined;
  if (el.traits?.includes('SecureTextField') === true || el.subrole === 'AXSecureTextField') return true;
  return Array.isArray(el.traits) ? false : undefined;
}

/** The identifier UIKit gives the dimming view it lays under a sheet or a popover presented over a screen (idb's `AXUniqueId`, WDA's `name`). */
const DISMISS_REGION = 'PopoverDismissRegion';

/**
 * The list IS A PRESENTED LAYER, listed alone (types.ts#UiNode.presentation on the root, `screen`): it holds UIKit's
 * dismiss region — the dimming view under a sheet or a popover, `Group 'dismiss popup' id=PopoverDismissRegion` —
 * and that region covers the whole screen (the `Application` element's frame). idb's describe-all lists only what
 * accessibility exposes, and a presentation hides the screen beneath it: the lab's medium sheet lists the region
 * (twice, `-402,-874 1206x2622`) and its own button, nothing of the host (tests/fixtures/truth/ios-iphone17-ios27/
 * sheet-medium.idb.json; over the scrolled host, sheet-medium-edges.idb.json, the regions alone). So a target beneath
 * is never in this tree: the presentation module reads the root's mark as Android's one presented window
 * (ui-tree/presentation.ts#byMarks: `scroll_until` sends no stroke for a target not in the tree — one at (201,175)
 * on the dim dismissed the sheet and read the target "fully visible after 1 swipe" — and the tap's wait says close it
 * first, `Presentation.alone`). Read here, where the raw element is, as android-tree-dialect.ts#presentedWindow reads
 * its dump. Specific: of every idb capture committed (tests/fixtures/idb-*.json and *.idb.json), only those two hold
 * the region. Residuals, stated: a presentation UIKit lays with no dimming view — a large-detent or full-screen sheet
 * (sheet-background.idb.json lists the sheet's button alone, no sign of the sheet), an alert, a transparent cover — is
 * no presented layer here; a dismiss region that does not reach the whole screen (a popover's on an iPad? unmeasured)
 * neither; and the screen beneath the region, were idb ever to list it too (unmeasured), reads as the layer's own —
 * covered by nothing, as the whole listing is the layer. docs/truth/live-ios-2026-10-18-visibility.md (iOS point 4);
 * ADR 0018 residual 6.
 */
function listsPresentedLayer(elements: readonly IdbElement[]): boolean {
  const app = appFrame(elements);
  if (app === undefined) return false;
  return elements.some((el) => el.AXUniqueId === DISMISS_REGION && el.frame !== undefined && coversWhole(el.frame, app));
}

/**
 * THE BACKDROP idb lists (types.ts#UiNode.presentation `backdrop`; ADR 0018, the amendment "idb's backdrop"): the
 * index of the first `GenericElement` with no label, no id and no value whose frame covers the `Application`
 * element's frame whole, and that is not the first element listed — undefined when none. idb lists a SwiftUI menu's
 * unhidden dimmed backdrop so, BETWEEN the menu's card and the screen beneath it: on the lab's blur-menu-unhidden
 * `K 380, W 448, GenericElement 0,0 402x874 (no label, no id, traits [Scrollable]), A 110, B 290, C 470, D 650`, where
 * WDA reads the same backdrop shown and A–D wholly `isVisible="0"` (tests/fixtures/truth/ios-iphone17-ios27/
 * blur-menu-unhidden.{idb,wda}.json). Marked, it covers what the flat list lists AFTER it (ui-tree/presentation.ts
 * #byMarks) — only ever a refusal more. The measured shape only: an unlabelled full-screen element of another type or
 * carrying a value (a web or map view) is content, never a menu's backdrop. Not the first listed: that is the
 * `Application` element itself. Not UIKit's dismiss region (an id and a label: `listsPresentedLayer`), nor the
 * keyboard's unlabelled `Spacer` (402x284). Residuals, stated: a screen-wide unlabelled overlay that lets touches
 * through (a decorative tint) refuses what idb lists after it — the safe direction, with the backdrop's way out in
 * the reply; a hidden backdrop idb does not list (blur-menu, -grouped, -stacked) stays unseen (ADR 0018 residual 9).
 */
function backdropOf(elements: readonly IdbElement[]): number | undefined {
  const app = appFrame(elements);
  if (app === undefined) return undefined;
  const i = elements.findIndex(
    (el, at) => at > 0 && el.type === 'GenericElement' && !el.AXLabel && !el.AXUniqueId && !el.AXValue && el.frame !== undefined && coversWhole(el.frame, app),
  );
  return i < 0 ? undefined : i;
}

/** The `Application` element's frame, the whole screen the list is judged against; undefined when none has area. */
const appFrame = (elements: readonly IdbElement[]): Rect | undefined => {
  const app = elements.find((el) => el.type === 'Application')?.frame;
  return app === undefined || rectArea(app) === 0 ? undefined : app;
};

/** `frame` covers `whole` entirely. */
const coversWhole = (frame: Rect, whole: Rect): boolean => {
  const on = rectIntersection(frame, whole);
  return on !== undefined && rectArea(on) === rectArea(whole);
};

/**
 * idb answered, but with no tree: an empty list, or elements none of which
 * has a frame with any area — measured 2026-10-06 as a lone
 * `{"type":"Application","AXFrame":"{{0, 0}, {0, 0}}"}` that idb kept
 * returning for 2.5 to 4+ minutes on a RENDERED screen, on two apps, while
 * WDA read the same screen in full (docs/bugs/2026-10-06-ios-idb-empty-tree-
 * persists-on-pin-screen.md). Parsed as a tree, it is a screen on which
 * nothing matches, so every `wait`/`detect`/`requires` read "absent", an
 * `absent` wait passed, and an ensure_state ladder escalated into its
 * `clearState` rung. Thrown as a READ error it is what it is — the device was
 * not read — and the layers above already handle that: a poll retries it and
 * quotes it on timeout, the detect probe says so, and the ladder refuses a
 * destructive rung on a probe that never read a tree (flow/engine.ts).
 *
 * The measured trigger (2026-10-07, docs/bugs/2026-10-07-one-wda-session-
 * makes-idb-stick-until-reboot.md) is an earlier WebDriverAgent session on
 * the simulator: its teardown leaves every LATER app launch with this tree
 * until a reboot. IosAdapter.launch re-enables accessibility automation
 * before each launch (and deep link) — device-checked 2026-10-07, 5/5 — so
 * this error is what an already-running stuck process, or a launch averi did
 * not make, still reads. For that process the write is too late: neither the
 * keys alone nor a `launch_app` on the running app (same pid) cured it; a
 * terminate and a new launch did (docs/bugs/2026-10-07-idb-empty-tree-advice-
 * relaunch-does-not-restart.md). Hence the advice names terminate-then-launch,
 * then a reboot.
 *
 * The reboot names the simulator this source is bound to: the command comes
 * from simulator-reboot.ts with the real UDID, not a `<udid>` placeholder
 * for the reader to fill in. The advice does not say whether the stderr
 * said that write failed: averi's reader is an agent reading a tool result,
 * who never sees the server's stderr, and the reboot is the next step
 * whether the pre-launch write failed or not — so the condition would add
 * nothing it could act on. (Saying WHICH it was would need the source to
 * know the adapter's last write — one module per simulator owning the write
 * and this error; not done.)
 *
 * The signature is deliberately narrow — no element with positive area, NOT
 * ui-tree/bare-tree.ts's `isBareTree`. A full-frame `Application` alone is
 * idb's normal launch transient and must stay a tree, and so must the other
 * bare shapes (a splash, a spinner): they are loading and will change.
 * Widening it waits on the device protocol's raw payloads. The synthetic root
 * is always 0×0 (parseIdbDescribeAll), so only the elements are asked.
 *
 * Not only the stuck state wears it (2026-10-08, docs/plans/2026-10-08-
 * round3-phase2-device-check.md, finding 5): on a healthy idb a read 0.4 s
 * after launch_app came back as this same 0×0 Application, and was bare a
 * moment later. The signature stays — the shapes are identical, and it is
 * still an unread device, never a rendered one — and the two are told apart
 * by time: IosAdapter.uiTree's one `settle` re-read (IDB_EMPTY_RETRY_MS) for
 * a one-shot caller, which throws this error again with `reread` set so the
 * message says the read was already retried — as Android's settle error says
 * "retried once after 1 s", "read twice, the first dump cut short" or "read
 * once" (android.ts), the adapter being the one thing that knows. The unretried form carries no launch sentence:
 * its readers are pollers (assert, scroll, wait timeouts, the keyboard
 * looks), which have read past the launch's first second over their budget,
 * and a one-shot read without `settle` has no reader to advise.
 * IdbTreeSource.read stays one read.
 */
export class IdbEmptyTreeError extends Error {
  /** The simulator the read was made on — the one the reboot advice names. */
  readonly udid: string;
  /** The raw payload's element types, in order — what the message names as the shape. */
  readonly types: readonly (string | undefined)[];
  /** Set when this is a RE-read's error: how long after the first empty read it was made, in ms. */
  readonly reread?: number;

  constructor(udid: string, types: readonly (string | undefined)[], opts: { reread?: number } = {}) {
    // The cause on the first line, the advice after a newline: a trace entry
    // quotes only the first line (util/error-message.ts#errorHeadline), so a probe
    // that fails every round repeats the cause, not a paragraph of advice; the
    // advice is said once per reply (ui-tree/miss.ts#unreadAdvice).
    // The first line is the same in both forms for that reason.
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

/** "an empty list", "only a 0×0 Application" (the measured shape), or "N elements, none with any area" for anything else. */
const describeEmptyPayload = (types: readonly (string | undefined)[]): string => {
  if (types.length === 0) return 'an empty list';
  if (types.length === 1 && types[0] === 'Application') return 'only a 0×0 Application';
  return `${countOf(types.length, 'element')}, none with any area`;
};

/**
 * idb's describe-all failed with "The simulator's accessibility service named no frontmost application" (D21,
 * docs/plans/2026-10-30-performance-backlog.md, "D21 diag"). Measured 2026-10-31 by the owner on the lab simulator,
 * raw simctl + idb, no averi: nine reboots, each with a fresh idb_companion started at one of three moments — right
 * after `simctl boot` returned (2 of 3 wedged), right after `simctl bootstatus -b` (3 of 3) or bootstatus + 3 s
 * (0 of 3). A wedged simulator stayed wedged for every read after it (230 failing reads, 277 ms median each): a
 * re-front of the app (`simctl launch` of the running app — same pid, state kept), terminate + launch, a NEW companion
 * on the same simulator and 30 s more of waiting each cured 0 of 5; only the next reboot did. HID was unaffected (an
 * `idb ui swipe` 5/5 while wedged) and the companion's log said nothing. So the cause is an accessibility query made
 * too soon after a boot — D20's device run started its companion right after the boot and met it on every read
 * (133 in a 90 s `scroll_until`, 5 of 5 repeats); the owner's D0 runs (through `ios-run.sh`, a script outside the
 * repo), which start it after bootstatus and 3 s, never did in 13 runs.
 *
 * Hence a PersistentReadError: no poll retries it (types.ts — polled, every waiting caller would wait to its deadline,
 * which is all D20's 90 s were), and averi neither re-fronts the app, nor re-reads, nor reboots: nothing short of a
 * reboot cures it, and averi does not boot simulators. The message says so and names the cure — the reboot
 * (simulator-reboot.ts, the one owner of the command, with the bound UDID), a companion started a few seconds after
 * the boot completes, or the WDA tree source, which does not read through idb.
 *
 * The first line carries the cause AND that it lasts until a reboot: a trace line, the launch's foreground note
 * (adapters/ios-foreground.ts#unchecked) and every one-line quote of a read error (ui-tree/miss.ts#unreadWords) keep
 * only the first line, and here the first line alone must already keep a reader from waiting it out. The measurement
 * and the cure follow beneath it.
 * Matched on idb's stderr — the CLI's and the helper's alike (runIdb throws the helper's nonzero answer as the same
 * ExecError) — on the words of the measured message, not its first word's case; the ExecError is kept as `cause`.
 * The stream and the exit status are fb-idb's, read from its source, not measured: the device run captured the CLI
 * with `2>&1` and recorded neither. fb-idb's main.py prints an IdbException's text to stderr and exits 1
 * (`print(e.args[0], file=sys.stderr); return 1`), and averi's D20 reply showed it as exec's
 * `Command failed (exit 1): idb ui describe-all … \n<that text>`. A timed-out read is never this error, whatever its
 * stderr held: a CLI killed at its budget says nothing about the accessibility service.
 */
export class IdbNoFrontmostError extends PersistentReadError {
  /** The simulator the read was made on — the one the reboot advice names. */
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

/** idb's words for the wedged accessibility service (IdbNoFrontmostError), as its stderr says them. */
const NO_FRONTMOST = /accessibility service named no frontmost application/i;

/** describe-all's budget — a busy screen is slower than a tap. */
export const DESCRIBE_ALL_TIMEOUT_MS = 15_000;

/**
 * idb's settle cadence (IosTreeSource.settleCadenceMs, ADR 0040): 300 ms, measured. describe-all
 * snapshots AX at once, in a 20–31 ms read (batch-3 B2 medians), so two reads 300 ms apart compare two snapshots about
 * 300 ms apart. Back-to-back reads through 105 moving trials (batch-2 B 45, batch-3 B2 60: list flings, a bounded
 * scroll, a paging carousel in a list), with resolveSettled replayed offline at each cadence: 0 wrong settles at 300,
 * 400 and 500; 1 at 250 and 1 at 200, both the carousel's last ~100 ms of deceleration. 300 is the least cadence with 0
 * in both batches — one 50 ms step above a failure, and 0/105 bounds the rate below ≈ 2.9 % (95 %), the same bound as
 * 500's. False-equal pairs at a 300 ms gap: 3 of 111 694 (2.7·10⁻⁵), no more frequent than at 400 or 500. Sheets and
 * the keyboard are moot on idb (AX reports the end frame at once, 15/15 each). A new value only from a re-measure.
 */
export const IDB_SETTLE_CADENCE_MS = 300;

/**
 * The idb tree source (`treeSource: idb`, and `auto`'s fallback): one `idb ui describe-all --json` per read, nothing
 * to start and nothing to dispose. `exec` defaults to the real one — the same
 * function IosAdapter defaults to, so in production the two share the
 * memoized Xcode probe without anyone passing anything. A test passes its
 * fake to both for the same effect, and to see the command line.
 */
export class IdbTreeSource implements IosTreeSource {
  readonly kind = 'idb' as const;
  readonly settleCadenceMs = IDB_SETTLE_CADENCE_MS;
  readonly typeable = IDB_TYPEABLE;
  private readonly udid: string;
  private readonly exec: ExecFn;
  /**
   * The simulator's idb helper (D7a): the read goes to it when it is ready and idle, and to the CLI otherwise (runIdb).
   * Not this source's to dispose — the IosAdapter it was handed with owns it.
   */
  private readonly helper: IdbHelper | undefined;

  constructor(opts: { udid: string; exec?: ExecFn; helper?: IdbHelper }) {
    this.udid = opts.udid;
    this.exec = opts.exec ?? defaultExec;
    this.helper = opts.helper;
  }

  async read(): Promise<UiNode> {
    return (await this.readOnce()).tree;
  }

  /**
   * The first `Application` element's AXLabel. idb's flat list starts with
   * it (measured 2026-10-09 on iOS 27.0: "Skeleton Internal", "Contacts",
   * SpringBoard's `' '`), but the element is found by type, not by place.
   * The same read as `read()` — an empty payload throws IdbEmptyTreeError
   * here too, so the caller can tell idb's launch transient (no tree yet)
   * from a tree of the wrong app. An empty AXLabel is `unlabelled`, as a
   * missing one is: no app is named by nothing. SpringBoard's answer carries
   * the `candidate` alert shape of the same elements when they have it (D54):
   * idb lists iOS's "Open in …?" alone under SpringBoard's Application.
   */
  async applicationLabel(): Promise<ApplicationLabel> {
    const { elements } = await this.readOnce();
    const label = elements.find((el) => el.type === 'Application')?.AXLabel;
    if (label === undefined || label === null || label === '') return { kind: 'unlabelled' };
    // alertShapeInIdb returns undefined at once for any Application label other than SpringBoard's ' '.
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
      // Any other failure says what failed first (A166): one-line quotes of a read error take its first line
      // (ui-tree/miss.ts#unreadWords), and exec's is the argv.
      throw new Error(e.causeFirst(), { cause: e });
    }
    const elements = idbElements(stdout.toString('utf8'));
    const tree = idbTree(elements);
    // Area on the NORMALIZED rects (rounded, a missing frame zeroed); the raw types only name the shape.
    if (!tree.children.some((el) => rectArea(el.rect) > 0)) throw new IdbEmptyTreeError(this.udid, elements.map((el) => el.type));
    return { elements, tree };
  }

  /** idb types no text this is sent: refused in idb's words (ADR 0037), nothing sent — never idb's Python trace. */
  typeWide(text: string): Promise<void> {
    return Promise.reject(new Error(idbTypingRefusal(text)));
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}
