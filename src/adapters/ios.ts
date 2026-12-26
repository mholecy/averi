import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec as defaultExec, ExecError, hostPaths, type ExecFn } from './exec.js';
import { simctl } from './xcode-env.js';
import { runIdb, warmIdbHelper } from './idb.js';
import type { IdbHelper } from './idb-helper.js';
import { screenshotPng } from './screenshot-bytes.js';
import { rebootSimulatorAdvice } from './simulator-reboot.js';
import { endingWith, errorHeadline } from '../util/error-message.js';
import { DESCRIBE_ALL_TIMEOUT_MS, IdbEmptyTreeError, type IosTreeSource } from './ios-tree-source.js';
import { SWIPE_DEFAULT_MS, type AppHolder, type DeepLinkOptions, type DeviceAdapter, type DeviceScreen, type Key, type LaunchOptions, type Point, type Termination, type TreeSourceFallback, type UiNode } from './types.js';
import { awaitForeground, type ForegroundCheck } from './ios-foreground.js';
import { appInfoBundle, appInfoNames, type AppBinary } from './simctl-appinfo.js';
import { noLinkHandler } from './ios-link-failure.js';
import { isSystemScheme, isWebScheme, linkScheme, PLUTIL_NO_SUCH_KEY, SCHEME_APPROVAL_DOMAIN, schemeApprovalKey, schemeApprovalWrite, urlSchemes } from './ios-url-schemes.js';
import { hostProcessPattern, pgrepReason, pgrepVerdict } from './ios-liveness.js';
import { ViewportMemo } from './viewport-memo.js';
import { iosGestureBand, iosSidewaysStatusBand, iosStatusBand } from './ios-screen-bands.js';
import { isAppDataContainer, resetDataContainer } from './ios-data-container.js';
import { sleep } from '../util/sleep.js';
import { throwIfCancelled } from '../util/cancellation.js';
import type { Typeable } from './typeable.js';
import { typingPathOf } from './ios-typing.js';

/** A healthy idb had a tree 1 s after every measured launch; the empty transient was seen at 0.4 to 0.5 s. */
export const IDB_EMPTY_RETRY_MS = 1_000;

export const IDB_SCREENSHOT_TIMEOUT_MS = DESCRIBE_ALL_TIMEOUT_MS;

const idbCaptureRemedy = (reboot?: string): string =>
  'check that `xcrun simctl list devices booted` lists the simulator and that its idb companion (idb_companion) is running; ' +
  'if it repeats, set AVERI_IOS_SCREENSHOT=simctl to capture through simctl' +
  (reboot === undefined ? '' : `, or ${reboot}`);
const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function iosScreenshotViaSimctl(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AVERI_IOS_SCREENSHOT === 'simctl';
}

/**
 * A pause after the first key keeps a React Native controlled input from dropping the tail of a burst. No length is
 * safe without it: bursts dropped from 2 characters on (docs/adr/0023-fill-types-a-dropped-tail-again.md).
 */
export const FIRST_KEY_ALONE_MS = 50;

export const PGREP_TIMEOUT_MS = 5_000;

/**
 * One disagreement can be a stale path (dropped and read again); a second means the pattern misses the app's process.
 */
const DISAGREEMENTS_TO_GIVE_UP = 2;

interface AppInfo extends AppBinary {
  names: readonly string[];
}

/**
 * ESRCH in simctl's own line, or its words: measured on iOS 27.0 alone, where both come. The same code or words also
 * stand indented beneath other errors, as `Underlying error`.
 */
const NO_SUCH_PROCESS = /^(?:An error was encountered processing the command \(domain=NSPOSIXErrorDomain, code=3\):|found nothing to terminate)$/m;

const nothingRan = (e: unknown): boolean => e instanceof ExecError && !e.didNotAnswer && NO_SUCH_PROCESS.test(e.stderr);

interface SchemeApproval {
  scheme: string;
  bundleId: string;
}
/** This adapter's own key, not iOS's `<opener>--><scheme>`. */
const approvalCacheKey = ({ scheme, bundleId }: SchemeApproval): string => `${bundleId}-->${scheme}`;

/**
 * `forgotten`: the launched app was terminated, so nothing is split or learned until the next launch. An app brought
 * forward by a tap or by another app's link is not seen.
 */
type FrontApp = { kind: 'unlaunched' } | { kind: 'launched'; bundleId: string } | { kind: 'forgotten' };

const UNLAUNCHED = Symbol('unlaunched');
type AppKey = string | typeof UNLAUNCHED;

function appKey(front: FrontApp): AppKey | undefined {
  switch (front.kind) {
    case 'unlaunched':
      return UNLAUNCHED;
    case 'launched':
      return front.bundleId;
    case 'forgotten':
      return undefined;
  }
}

export class IosAdapter implements DeviceAdapter {
  readonly platform = 'ios' as const;
  readonly typingDelivery = 'on-return' as const;
  get typeable(): Typeable {
    return this.treeSource.typeable;
  }

  get fallback(): TreeSourceFallback | undefined {
    return this.treeSource.fallback;
  }
  private readonly exec: ExecFn;
  private readonly udid: string;
  private readonly treeSource: IosTreeSource;
  private readonly idbHelper: IdbHelper | undefined;
  /** Fixed for the adapter's life: idb and simctl frames differ (the Dynamic Island), and frames are compared. */
  private readonly screenshotVia: 'idb' | 'simctl';
  private front: FrontApp = { kind: 'unlaunched' };
  private readonly dropsTail = new Set<AppKey>();

  constructor(opts: {
    udid: string;
    exec?: ExecFn;
    treeSource: IosTreeSource;
    idbHelper?: IdbHelper;
  }) {
    this.udid = opts.udid;
    this.exec = opts.exec ?? defaultExec;
    this.treeSource = opts.treeSource;
    this.idbHelper = opts.idbHelper;
    this.screenshotVia = iosScreenshotViaSimctl() ? 'simctl' : 'idb';
  }

  private simctl(args: string[], timeoutMs?: number) {
    return simctl(this.exec, args, timeoutMs);
  }

  private idb(args: string[], timeoutMs?: number) {
    return runIdb(this.exec, this.udid, args, { timeoutMs, helper: this.idbHelper });
  }

  /** Not when the adapter is built: a session that only installs, terminates or reads logs never needs idb. */
  private warmIdb(): void {
    if (this.idbHelper !== undefined) warmIdbHelper(this.exec, this.idbHelper);
  }

  private idbUi(args: string[]) {
    return this.idb(['ui', ...args]);
  }

  /**
   * `--` so that a text starting with a dash is typed, not parsed as an option. `typed` keeps the text out of every
   * failure.
   */
  private idbText(text: string) {
    return runIdb(this.exec, this.udid, ['ui', 'text', '--', text], { helper: this.idbHelper, typed: [3] });
  }

  /**
   * Only idb's empty tree is retried, once, and only for a one-shot caller (`settle`): a poller's interval is its
   * retry.
   */
  async uiTree(opts: { settle?: boolean } = {}): Promise<UiNode> {
    this.warmIdb();
    try {
      return await this.treeSource.read();
    } catch (e) {
      if (!opts.settle || !(e instanceof IdbEmptyTreeError)) throw e;
    }
    await sleep(IDB_EMPTY_RETRY_MS);
    try {
      return await this.treeSource.read();
    } catch (e) {
      if (e instanceof IdbEmptyTreeError) throw new IdbEmptyTreeError(e.udid, e.types, { reread: IDB_EMPTY_RETRY_MS });
      throw e;
    }
  }

  dispose(): Promise<void> {
    return Promise.all([this.treeSource.dispose(), this.idbHelper?.dispose()]).then(() => undefined);
  }

  async install(appPath: string): Promise<void> {
    // A reinstall can move the container and rename the app; the bundle id is not known here, so every entry goes.
    this.appInfoCache.clear();
    this.urlSchemesCache.clear();
    this.schemeApprovals.clear();
    this.disagreements.clear();
    this.launchctlOnly.clear();
    await this.simctl(['install', this.udid, appPath], 120_000);
  }

  async launch(bundleId: string, opts: LaunchOptions = {}): Promise<AppHolder> {
    if (opts.activity !== undefined || opts.intent !== undefined) {
      throw new Error(
        'activity/intent launch is Android-only (iOS apps have a single entry point) — ' +
          'use open_deep_link, or wrap the step in an `android:` platform override',
      );
    }
    this.warmIdb();
    // Awaited first, so the source's start never races the wipe or the launch (ADR 0046).
    await this.treeSource.startBeforeLaunch?.(bundleId);
    // That start can take minutes, and nothing is wiped yet (ADR 0052).
    throwIfCancelled();
    // Both must have ended before anything is thrown or launched (ADR 0047, amendment A248).
    const before = await Promise.allSettled([
      opts.clearState ? this.clearAppData(bundleId).then(opts.onWiped) : undefined,
      this.prepareForOpen(`launching ${bundleId}`),
    ]);
    for (const step of before) if (step.status === 'rejected') throw step.reason;
    await this.simctl(['launch', this.udid, bundleId]);
    this.front = { kind: 'launched', bundleId };
    // `simctl launch` returns before the app is in front.
    return awaitForeground(this.foregroundCheck(bundleId));
  }

  /** An answer with neither a name nor a Path is not cached, so it is asked again. */
  private readonly appInfoCache = new Map<string, AppInfo>();

  private ownerOf(label: string): string | undefined {
    for (const [bundle, info] of this.appInfoCache) if (info.names.includes(label)) return bundle;
    return undefined;
  }

  /** The cause goes first in the error: its readers quote one line, and exec's first line is the argv. */
  private async appInfo(bundleId: string): Promise<AppInfo> {
    const cached = this.appInfoCache.get(bundleId);
    if (cached !== undefined) return cached;
    let stdout: Buffer;
    try {
      ({ stdout } = await this.simctl(['appinfo', this.udid, bundleId], 10_000));
    } catch (e) {
      throw e instanceof ExecError ? new Error(e.causeFirst(), { cause: e }) : e;
    }
    const text = stdout.toString('utf8');
    const info: AppInfo = { names: appInfoNames(text), ...appInfoBundle(text) };
    if (info.names.length > 0 || info.path !== undefined) this.appInfoCache.set(bundleId, info);
    return info;
  }

  /** Throws when there is no name, so that a format drift cannot silently switch the foreground check off. */
  private async appNames(bundleId: string): Promise<readonly string[]> {
    const { names } = await this.appInfo(bundleId);
    if (names.length === 0) throw new Error('simctl appinfo listed neither CFBundleDisplayName nor CFBundleName');
    return names;
  }

  private accessibilityAutomationAnnounced = false;

  /**
   * A WebDriverAgent teardown leaves both keys at 0, and every app started after it gives idb an empty tree
   * (docs/bugs/2026-10-07-one-wda-session-makes-idb-stick-until-reboot.md).
   * Two writes: the simulator has no shell, and a dictionary write would replace the domain's other keys.
   */
  private async prepareForOpen(what: string, approval?: SchemeApproval): Promise<void> {
    const keys = ['AutomationEnabled', 'ApplicationAccessibilityEnabled'] as const;
    const approving = approval !== undefined && this.schemeApprovals.get(approvalCacheKey(approval)) !== 'failed';
    const results = await Promise.allSettled([
      ...keys.map((key) => this.simctl(['spawn', this.udid, 'defaults', 'write', 'com.apple.Accessibility', key, '-bool', 'true'], 10_000)),
      ...(approving ? [this.simctl(['spawn', this.udid, ...schemeApprovalWrite(approval.scheme, approval.bundleId)], 10_000)] : []),
    ]);
    const writes = results.slice(0, keys.length);
    if (approving) this.judgeSchemeApproval(approval, results[keys.length]);
    const failed = writes.findIndex((w) => w.status === 'rejected');
    const write = writes[failed];
    if (write?.status === 'rejected') {
      const reason = errorHeadline(write.reason);
      console.error(
        `averi: could not set com.apple.Accessibility ${keys[failed]} on ${this.udid} before ${what} (${reason}) — ` +
          'idb may read an empty tree after an earlier WebDriverAgent session on this simulator; ' +
          `if it does, ${rebootSimulatorAdvice(this.udid)}`,
      );
      return;
    }
    if (!this.accessibilityAutomationAnnounced) {
      this.accessibilityAutomationAnnounced = true;
      console.error(
        `averi: set com.apple.Accessibility AutomationEnabled and ApplicationAccessibilityEnabled to true on ${this.udid} ` +
          '(simulator-wide, not restored; before every launch, so an earlier WebDriverAgent session cannot leave idb reading an empty tree)',
      );
    }
  }

  /**
   * `failed` is not tried again until install(); `written` is written again on every link, in case the key was deleted.
   */
  private readonly schemeApprovals = new Map<string, 'written' | 'failed'>();

  private judgeSchemeApproval(approval: SchemeApproval, result: PromiseSettledResult<unknown> | undefined): void {
    const key = approvalCacheKey(approval);
    const { scheme, bundleId } = approval;
    if (result?.status === 'rejected') {
      this.schemeApprovals.set(key, 'failed');
      console.error(
        `averi: could not pre-approve ${scheme} links to ${bundleId} for simctl openurl on ${this.udid} ` +
          `(${errorHeadline(result.reason)}) — iOS may ask "Open in “…”?" first, and the reply names the ` +
          'alert if it does; not tried again until the app is installed again',
      );
      return;
    }
    if (this.schemeApprovals.get(key) === 'written') return;
    this.schemeApprovals.set(key, 'written');
    console.error(
      `averi: recorded iOS's "Open" answer for ${scheme} links to ${bundleId} from simctl openurl on ${this.udid} ` +
        `(${SCHEME_APPROVAL_DOMAIN} ${schemeApprovalKey(scheme)} = ${bundleId}; simulator-wide, not restored; ` +
        `before every link to the app's own scheme, so iOS should not ask "Open in “…”?")`,
    );
  }

  async terminate(bundleId: string): Promise<Termination> {
    const answer = await this.simctl(['terminate', this.udid, bundleId]).then(
      () => 'sent' as const,
      (e: unknown) => {
        if (nothingRan(e)) return 'nothing-running' as const;
        throw e;
      },
    );
    if (this.front.kind === 'launched' && this.front.bundleId === bundleId) this.front = { kind: 'forgotten' };
    return answer;
  }

  /**
   * The scheme lookup comes first: the pre-approval must land before `openurl`
   * (docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md, amendments D49a and D58).
   */
  async openDeepLink(url: string, opts: DeepLinkOptions = {}): Promise<AppHolder> {
    this.warmIdb();
    const approval = await this.linkHandler(url, opts.appId);
    throwIfCancelled();
    await this.prepareForOpen(`opening ${url}`, approval);
    await this.simctl(['openurl', this.udid, url]).catch((e: unknown) => {
      throw noLinkHandler(e, url) ?? e;
    });
    if (approval === undefined) return { holder: 'none' };
    const handler = approval.bundleId;
    const answer = await awaitForeground(this.foregroundCheck(handler, { link: url }));
    if (answer.holder === 'none') this.front = { kind: 'launched', bundleId: handler };
    return answer;
  }

  private foregroundCheck(bundleId: string, extra: Pick<ForegroundCheck, 'link'> = {}): ForegroundCheck {
    return {
      bundleId,
      label: () => this.treeSource.applicationLabel(),
      names: () => this.appNames(bundleId),
      ownerOf: (label) => this.ownerOf(label),
      source: this.treeSource.kind,
      alert: this.treeSource.systemAlert?.bind(this.treeSource),
      ...extra,
    };
  }

  private async linkHandler(url: string, appId: string | undefined): Promise<SchemeApproval | undefined> {
    const scheme = linkScheme(url);
    if (appId === undefined || scheme === undefined || isWebScheme(scheme) || isSystemScheme(scheme)) return undefined;
    return (await this.urlSchemes(appId, url))?.includes(scheme) === true ? { scheme, bundleId: appId } : undefined;
  }

  /**
   * `undefined` is cached for a failed plutil read. An appinfo failure is not cached: the app may be installed later
   * outside averi.
   */
  private readonly urlSchemesCache = new Map<string, readonly string[] | undefined>();

  private async urlSchemes(bundleId: string, url: string): Promise<readonly string[] | undefined> {
    if (this.urlSchemesCache.has(bundleId)) return this.urlSchemesCache.get(bundleId);
    const unread = (e: unknown, then: string): undefined => {
      console.error(
        `averi: could not read ${bundleId}'s URL schemes (${errorHeadline(e)}) — ` +
          `opening ${url} without waiting for ${bundleId} to come forward${then}`,
      );
      return undefined;
    };
    let path: string | undefined;
    try {
      ({ path } = await this.appInfo(bundleId));
    } catch (e) {
      return unread(e, '; asked again on the next link');
    }
    if (path === undefined) return unread(new Error('simctl appinfo listed no Path'), '; asked again on the next link');
    let schemes: readonly string[] | undefined;
    try {
      schemes = await this.readUrlSchemes(path);
    } catch (e) {
      schemes = unread(e, ', and will not wait for it on later links until the app is installed again');
    }
    this.urlSchemesCache.set(bundleId, schemes);
    return schemes;
  }

  private async readUrlSchemes(path: string): Promise<readonly string[]> {
    try {
      const { stdout } = await this.exec('plutil', ['-extract', 'CFBundleURLTypes', 'json', '-o', '-', join(path, 'Info.plist')], { timeoutMs: 10_000 });
      return urlSchemes(stdout.toString('utf8'));
    } catch (e) {
      if (e instanceof ExecError && PLUTIL_NO_SUCH_KEY.test(e.stderr)) return [];
      throw e;
    }
  }

  /**
   * No simctl fallback when idb fails: the two draw the Dynamic Island differently, and frames must come from one
   * source.
   */
  async screenshot(): Promise<Buffer> {
    if (this.screenshotVia === 'idb') return this.idbScreenshot();
    const dir = await mkdtemp(join(tmpdir(), 'averi-'));
    const file = join(dir, 'screen.png');
    try {
      await this.simctl(['io', this.udid, 'screenshot', file]);
      // simctl exits 0 even when the file is empty.
      return screenshotPng(await readFile(file), {
        device: `simulator ${this.udid}`,
        command: `xcrun simctl io ${this.udid} screenshot <file>`,
        remedy: `Re-check \`xcrun simctl list devices booted\` and retry; if it repeats, ${rebootSimulatorAdvice(this.udid)}.`,
      });
    } finally {
      // A cleanup that fails must not replace the capture's answer.
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** The remedy goes on the first line: it is all a capture's callers quote. */
  private async idbScreenshot(): Promise<Buffer> {
    let stdout: Buffer;
    try {
      ({ stdout } = await this.idb(['screenshot', '-'], IDB_SCREENSHOT_TIMEOUT_MS));
    } catch (e) {
      if (!(e instanceof ExecError) || e.headline !== undefined) throw e;
      const [first, ...rest] = e.message.split('\n');
      throw new Error([`${first} — ${idbCaptureRemedy()}`, ...rest].join('\n'), { cause: e });
    }
    return screenshotPng(stdout, {
      device: `simulator ${this.udid}`,
      command: `idb screenshot - --udid ${this.udid}`,
      remedy: `${capitalized(idbCaptureRemedy(rebootSimulatorAdvice(this.udid)))}.`,
    });
  }

  async tap(x: number, y: number): Promise<void> {
    await this.idbUi(['tap', String(x), String(y)]);
  }

  private readonly viewportMemo = new ViewportMemo(async () => {
    const { stdout } = await this.idb(['describe', '--json']);
    const parsed = JSON.parse(stdout.toString('utf8')) as {
      screen_dimensions?: { width_points?: number; height_points?: number };
    };
    const dims = parsed.screen_dimensions;
    if (!dims?.width_points || !dims.height_points) {
      throw new Error('idb describe returned no screen_dimensions.{width,height}_points');
    }
    const size = { width: dims.width_points, height: dims.height_points };
    const gestureBand = iosGestureBand(size);
    const sidewaysStatusBand = iosSidewaysStatusBand(size);
    return { ...size, statusBand: iosStatusBand(size), ...(sidewaysStatusBand !== undefined && { sidewaysStatusBand }), ...(gestureBand !== undefined && { gestureBand }) };
  });

  /** In points. */
  viewport(opts?: { fresh?: boolean }): Promise<DeviceScreen> {
    return this.viewportMemo.get(opts);
  }

  async swipe(from: Point, to: Point, durationMs = SWIPE_DEFAULT_MS): Promise<void> {
    await this.idbUi(['swipe',
      String(from.x), String(from.y), String(to.x), String(to.y),
      '--duration', String(durationMs / 1000)]);
  }

  async typeText(text: string): Promise<void> {
    // idb refuses `ui text ''` with an error (docs/bugs/2026-10-07-ios-fill-empty-value-fails-in-idb.md).
    if (text === '') return;
    if (typingPathOf(text) === 'wda') {
      await this.treeSource.typeWide(text);
      return;
    }
    // Every text here is ASCII, so the first UTF-16 unit is the whole first character.
    const key = appKey(this.front);
    if (key !== undefined && this.dropsTail.has(key) && text.length > 1) {
      await this.idbText(text[0]);
      await sleep(FIRST_KEY_ALONE_MS);
      await this.idbText(text.slice(1));
      return;
    }
    await this.idbText(text);
  }

  /** Sticky for this adapter's life: the split costs less than another dropped tail and its retype. */
  noteDroppedTail(): void {
    const key = appKey(this.front);
    if (key !== undefined) this.dropsTail.add(key);
  }

  async clearText(count: number): Promise<void> {
    if (count <= 0) return;
    // HID 42 = Backspace, HID 76 = Forward Delete: together they clear wherever the cursor is.
    await this.idbUi(['key-sequence', ...Array(count).fill('42')]);
    await this.idbUi(['key-sequence', ...Array(count).fill('76')]);
  }

  async pressKey(key: Key): Promise<void> {
    if (key === 'back') throw new Error('pressKey("back") has no iOS equivalent — use a back button selector or swipe');
    if (key === 'home') await this.idbUi(['button', 'HOME']);
    else await this.idbUi(['key', '40']); // HID usage 40 = Return/Enter
  }

  // No `keyboard` oracle: the iOS keyboard is part of the accessibility tree, so what it covers is read from the tree.

  get settleCadenceMs(): number | undefined {
    return this.treeSource.settleCadenceMs;
  }

  get keyboardAdvice(): string {
    const fix =
      this.treeSource.kind === 'wda'
        ? 'name them under app.ios.keyboardDismiss in averi.yaml (tap: { id: <title> }, accessory: true) and the guard taps the first one on screen before a covered target'
        : 'tap one yourself first: with treeSource: idb no guard acts, so app.ios.keyboardDismiss is inert ' +
          '(with treeSource: wda the guard taps its first on-screen entry before a covered target)';
    return (
      'the keyboard is part of the accessibility tree and no key hides it without a side effect: there is no back key, ' +
      "the return key submits from the field, WebDriverAgent's keyboard/dismiss fails and a swipe does nothing; " +
      'a tap on a neutral, non-interactive element (a title label) was measured to hide it without submitting, ' +
      `and so was the input-accessory toolbar's Done — ${fix}; ` +
      'typing with a hardware keyboard keeps the software keyboard from showing'
    );
  }

  private hostListUnreadable = false;
  private readonly disagreements = new Map<string, number>();
  private readonly launchctlOnly = new Set<string>();

  /**
   * A no from pgrep is never trusted alone: a stale path would read as a crash. `/usr/bin/pgrep`, absolute: a Homebrew
   * one on PATH has other exit codes and regex flavour (ADR 0039).
   */
  async isAppRunning(bundleId: string): Promise<boolean> {
    if (this.hostListUnreadable || this.launchctlOnly.has(bundleId)) return this.launchctlLists(bundleId);
    let info: AppBinary;
    try {
      info = await this.appInfo(bundleId);
    } catch {
      return this.launchctlLists(bundleId);
    }
    const pattern = hostProcessPattern(info, this.udid);
    if (pattern === undefined) return this.launchctlLists(bundleId);
    let failure: unknown = undefined;
    try {
      await this.exec('/usr/bin/pgrep', ['-f', pattern], { timeoutMs: PGREP_TIMEOUT_MS });
    } catch (err) {
      failure = err;
    }
    switch (pgrepVerdict(failure)) {
      case 'yes':
        this.disagreements.delete(bundleId);
        return true;
      case 'no':
        return this.confirmNo(bundleId);
      case 'unreadable':
        this.hostListUnreadable = true;
        console.error(
          `averi: the host process list is unreadable (${pgrepReason(failure, hostPaths())}) — ` +
            `app liveness on ${this.udid} asks launchctl instead (~240 ms a check)`,
        );
        return this.launchctlLists(bundleId);
      default:
        return this.launchctlLists(bundleId);
    }
  }

  private async confirmNo(bundleId: string): Promise<boolean> {
    const running = await this.launchctlLists(bundleId);
    if (!running) {
      this.disagreements.delete(bundleId);
      return false;
    }
    this.appInfoCache.delete(bundleId);
    const inARow = (this.disagreements.get(bundleId) ?? 0) + 1;
    this.disagreements.set(bundleId, inARow);
    if (inARow >= DISAGREEMENTS_TO_GIVE_UP) {
      this.launchctlOnly.add(bundleId);
      console.error(
        `averi: the host process list and launchctl disagree ${DISAGREEMENTS_TO_GIVE_UP} times in a row on ${bundleId} (pgrep: not running; launchctl: running) — ` +
          `its liveness on ${this.udid} asks launchctl alone from now on (~240 ms a check)`,
      );
    }
    return true;
  }

  /** The bracket makes the match exact: without it `com.x.app` matches `com.x.app.dev`. */
  private async launchctlLists(bundleId: string): Promise<boolean> {
    const { stdout } = await this.simctl(['spawn', this.udid, 'launchctl', 'list']);
    return stdout.toString('utf8').includes(`UIKitApplication:${bundleId}[`);
  }

  /** The simulator's clock is the host's. */
  async logs(lastSeconds: number): Promise<string[]> {
    const start = formatLogDate(new Date(Date.now() - lastSeconds * 1000));
    const { stdout } = await this.simctl(
      ['spawn', this.udid, 'log', 'show', '--style', 'compact', '--start', start],
      60_000,
    );
    return stdout.toString('utf8').split('\n').filter((l) => l.trim() !== '');
  }

  private async clearAppData(bundleId: string): Promise<void> {
    await this.terminate(bundleId).catch((e: unknown) => {
      throw endingWith(e, 'nothing was wiped or launched');
    });
    const { stdout } = await this.simctl(['get_app_container', this.udid, bundleId, 'data']);
    const container = stdout.toString('utf8').trim();
    if (!isAppDataContainer(container, this.udid)) throw new Error(`Unexpected app container path: ${container}`);
    await resetDataContainer(container);
  }
}

/** Local time, as `log show --start` expects. */
function formatLogDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}
