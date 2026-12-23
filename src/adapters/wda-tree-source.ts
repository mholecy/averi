import { errorMessage } from '../util/error-message.js';
import { WdaServer, type WdaServerOptions } from './wda.js';
import { appUnderSpringBoard, parseWdaSourceValue } from './wda-source.js';
import { alertInWda } from './ios-system-alert.js';
import { WDA_TYPEABLE } from './ios-typing.js';
import type { ApplicationLabel, IosTreeSource } from './ios-tree-source.js';
import { FOREGROUND_WAIT_MS, type SystemAlert, type UiNode } from './types.js';
import { monotonicNow } from '../util/clock.js';
import { formatSeconds } from '../util/duration.js';
import { sleep } from '../util/sleep.js';

/**
 * The cadence at which two WebDriverAgent `/source` reads may prove an element holds still (ADR 0040): 300 ms, measured
 * (A41b, 2026-11-12, docs/truth/live-records/a41-probe/: WDA's settle replayed at 300 ms, 0 wrong in 60 moving,
 * uncensored settles over 60 trials — M1a, M1b, M2 20 each).
 */
export const WDA_SETTLE_CADENCE_MS = 300;

/** The pause before `/source` is read again after SpringBoard's tree with an app's card filling the screen (read). */
const SPRINGBOARD_REREAD_MS = 200;

/**
 * How long after its last wrong answer a spent wait still counts for a read that starts then (WdaTreeSource.read).
 * Longer than a caller's pause before it tries again (500 ms at most: interact/resolve.ts#DEFAULT_POLL_MS), with room
 * for a loaded host. Counted to the read's start, so a slow `/source` does not make a retry wait again. Past it the
 * caller has moved on, and a wrong tree is a new event.
 */
const SPENT_WAIT_KEPT_MS = 2_000;

/**
 * Whether a start before a launch may begin (ADR 0046's A41d amendment): WebDriverAgent's build is cached — a check
 * that fails counts as not cached — and the source was not released while it was asked. A build is minutes of
 * `xcodebuild`, never run inside a launch; the first read runs it.
 */
export async function mayStartBeforeLaunch(wda: { buildCached(): Promise<boolean> }, released: () => boolean): Promise<boolean> {
  return (await wda.buildCached().catch(() => false)) && !released();
}

/**
 * The error of a call on a released WebDriverAgent source (a select_device deselected the simulator, or averi is
 * shutting down): a release, never a WDA that "did not come up" — WdaTreeSource.startBeforeLaunch passes it on unchanged.
 */
class TreeSourceReleasedError extends Error {}

/**
 * The WebDriverAgent adapter at the iOS tree-source seam (ios-tree-source.ts):
 * owns ONE WdaServer for its simulator and turns `/source` into the
 * normalized tree. wda.ts (the server's lifecycle) and wda-source.ts (the
 * payload's parsing) stay coupled through nothing but
 * `source(): Promise<unknown>`, on purpose — each is testable without the
 * other.
 *
 * The server is constructed with the source. That is cheap (a per-UDID port
 * allocation and a log path — no process until the first read, since
 * WdaServer.source() runs ensureRunning itself, or a launch's start) and it makes the source
 * terminal after dispose(). That state IS reachable from a tool call: run_flow
 * and ensure_state hold one adapter across many reads, and a select_device
 * that lands mid-flow evicts and disposes that adapter (registry.evict). A
 * fresh WdaServer for the next read would serve the DESELECTED simulator —
 * an orphan of the 0.8.1 bug class, since nothing would dispose it. So the
 * read is refused, with wording for the two ways it happens — the device was
 * deselected, or averi is shutting down — rather than WdaServer's own "the
 * process is exiting", which is only true for the second.
 *
 * Ownership runs lifecycle → registry → IosAdapter → here → WdaServer, and
 * disposal runs down the same chain, never across it: dispose() IS
 * WdaServer.shutdown(), which stops the child and waits for the port to go
 * quiet — the part of a process shutdown that takes time, and the reason the
 * chain returns promises all the way up
 * (docs/bugs/2026-09-18-wda-orphan-after-server-restart.md).
 *
 * Takes WdaServerOptions whole, so the fakes that drive WdaServer's own tests
 * (fetch, spawn, exec, DerivedData) drive this adapter unchanged. There is
 * deliberately no second seam for a fake server: the one adapter it would
 * ever have is WdaServer, and one adapter means a hypothetical seam.
 */
export class WdaTreeSource implements IosTreeSource {
  readonly kind = 'wda' as const;
  readonly settleCadenceMs = WDA_SETTLE_CADENCE_MS;
  readonly typeable = WDA_TYPEABLE;
  private readonly udid: string;
  private readonly server: WdaServer;
  private disposed = false;
  /**
   * The failed activeAppInfo ask, and the WDA start (WdaServer.upGeneration) it failed on: that child is not asked
   * again — its error is thrown again at once — until a /source read succeeds on it (applicationLabel).
   */
  private failedAsk: { generation: number; error: unknown } | undefined;

  /**
   * The last wait `read` spent whole on SpringBoard's tree: the WDA start and the app's card it was for, its first
   * wrong answer and its last. A wrong answer for the same two fails at once in a read
   * started within SPENT_WAIT_KEPT_MS of the last.
   */
  private spentWait: { generation: number | undefined; bundleId: string; since: number; last: number } | undefined;

  constructor(opts: WdaServerOptions) {
    this.udid = opts.udid;
    this.server = new WdaServer(opts);
  }

  /**
   * One `/source`, as a tree. WebDriverAgent can answer SpringBoard's tree while an app's card fills the screen, its
   * first read after a start above all (A237, ADR 0046's A237 amendment). Such an answer
   * (wda-source.ts#appUnderSpringBoard) is read again for up to FOREGROUND_WAIT_MS, then the read fails: every
   * `absent:` would pass on it. A caller that tries again soon after is not made to wait again (`spentWait`). The
   * first other tree says on stderr when it came.
   */
  async read(): Promise<UiNode> {
    const started = monotonicNow();
    let wait: { generation: number | undefined; since: number } | undefined;
    for (;;) {
      const payload = await this.guarded(() => this.server.source());
      this.failedAsk = undefined; // WDA answered a read: the launch's wait may ask it again
      const now = monotonicNow();
      const generation = this.server.upGeneration();
      const kept = this.spentWait;
      const counts = kept?.generation === generation && started - (kept?.last ?? 0) <= SPENT_WAIT_KEPT_MS;
      const spent = counts ? kept : undefined;
      const app = appUnderSpringBoard(payload);
      if (app === undefined) {
        this.spentWait = undefined;
        const first = wait ?? spent;
        if (first !== undefined) {
          console.error(
            "averi: WebDriverAgent read SpringBoard's tree though an app's card filled the screen; " +
              `another tree came ${formatSeconds(now - first.since)} after the first such read`,
          );
        }
        return parseWdaSourceValue(payload);
      }
      if (wait === undefined || wait.generation !== generation) {
        wait = { generation, since: spent?.bundleId === app.bundleId ? spent.since : now };
      }
      if (now + SPRINGBOARD_REREAD_MS >= wait.since + FOREGROUND_WAIT_MS) {
        this.spentWait = { ...wait, last: now, bundleId: app.bundleId };
        const name = app.label === null ? app.bundleId : `${app.label} (${app.bundleId})`;
        throw new Error(
          `WebDriverAgent read SpringBoard's tree for ${formatSeconds(now - wait.since)}, though the card of ${name} ` +
            'fills the screen — it says nothing about the app, so it was not used\n' +
            'Read again, or take a screenshot, which still works. If it repeats, `pkill -f WebDriverAgentRunner`: the next ' +
            'read starts WebDriverAgent again, and just after a start it may meet the same tree once more',
        );
      }
      await sleep(SPRINGBOARD_REREAD_MS);
    }
  }

  /**
   * Brings WebDriverAgent up without reading a tree — WdaServer.ensureRunning, within its own bounds (the package, a
   * first build, /status). A failure here is "WDA cannot be brought up", unlike a failed /source on a WDA that is up.
   * Released → the released error, as `guarded`.
   */
  bringUp(): Promise<void> {
    return this.guarded(() => this.server.ensureRunning());
  }

  /**
   * Brings WebDriverAgent up before the launch of `bundleId` and resolves once it is up (IosTreeSource.
   * startBeforeLaunch, ADR 0046's A41d amendment), so the first read after the launch finds it up. WdaServer.
   * ensureRunning — its own bounds (/status within the ready timeout) and single-flight, so a read starting WDA is
   * joined. WDA up (WdaServer.upGeneration) → nothing: a launch sends no `/status` probe and restarts nothing. Not
   * mayStartBeforeLaunch (no cached build, or released) → nothing: a build is minutes, and the first read runs it.
   * A start that fails rejects saying the launch touched nothing, WDA's own error (bringUp) quoted and kept as its
   * cause, and is not kept: the next start or read tries again. Released during the start → the released error as it
   * is, never a WDA that did not come up.
   */
  async startBeforeLaunch(bundleId: string): Promise<void> {
    if (this.disposed || this.server.upGeneration() !== undefined) return;
    if (!(await mayStartBeforeLaunch(this, () => this.disposed))) return;
    try {
      await this.bringUp();
    } catch (err) {
      if (err instanceof TreeSourceReleasedError) throw err;
      throw new Error(`WebDriverAgent did not come up before launching ${bundleId} — nothing was wiped or launched: ${errorMessage(err)}`, { cause: err });
    }
  }

  /** Whether WDA's build is cached, so a start runs no `xcodebuild build-for-testing` (WdaServer.isBuilt). */
  buildCached(): Promise<boolean> {
    return this.server.isBuilt();
  }

  /**
   * Which app WebDriverAgent reads — asked only of a WDA that is up (D48;
   * ADR 0032's D48 amendment). WDA's sessionless `/source` lags an app
   * switch as idb does: batch-2 D (main 39c1fcda) read Contacts' whole tree
   * in 2 of 5 `ui_snapshot`s right after `launch_app` of the lab app. The
   * mechanism (WDA 16.1.7's source): with no session, `/source` reads
   * `fb_activeApplication` — the first app AX lists as active — and AX still
   * lists the previous app for a moment after `simctl launch` returns.
   *
   * So the launch asks the same question `/source` answers, by bundle id:
   * `GET /wda/activeAppInfo` (WdaServer.activeAppInfo) resolves the app the
   * same way and walks no tree — not `/source` itself (a full tree read per
   * poll, 0.9–1.25 s in that run, and display names to match), and not
   * idb's Application label (another reader, whose lag is not `/source`'s).
   *
   * - WDA not up (WdaServer.upGeneration: no start of ours reached /status, or it
   *   exited or was stopped since) → `declined`, no device call: WDA is not
   *   started here (activeAppInfo itself fails as not up, nothing sent), and
   *   a build on first use is minutes (a launch
   *   starts a WDA whose build is cached before `simctl launch`,
   *   startBeforeLaunch).
   * - up → `bundle` with the payload's `value.bundleId`, `unlabelled` when it
   *   is not a non-empty string (a start up whose session is still being
   *   opened is asked once it is open, WdaServer.activeAppInfo — only an
   *   answer carrying that session is read; a start that does not keep its
   *   session throws notUp, remembered for that generation like any failed
   *   ask); WDA's error (port, log) when the ask fails —
   *   asked once per WDA child until it proves it answers: after a failed
   *   ask the same child is not asked again — the remembered error is thrown
   *   at once, so every later launch still carries its "could not check"
   *   note (never a silent decline, which is D48's bug) without paying the
   *   ask's budget again on a wedged runner. A /source read that succeeds
   *   clears it, and so does a restart (a new upGeneration).
   *   The bundle id is matched exactly by the wait (ios-foreground.ts): WDA
   *   reports the app's canonical CFBundleIdentifier, the id `simctl launch`
   *   was given — no case folding, by design.
   * - released → the released error (checked first: a shut-down server is
   *   not up, and `declined` would hide the release), as `guarded`.
   */
  async applicationLabel(): Promise<ApplicationLabel> {
    if (this.disposed) throw this.released();
    const generation = this.server.upGeneration();
    if (generation === undefined) return { kind: 'declined' };
    if (this.failedAsk?.generation === generation) throw this.failedAsk.error;
    const remember = (err: unknown): never => {
      if (!this.disposed) this.failedAsk = { generation, error: err };
      throw err;
    };
    const payload = await this.guarded(() => this.server.activeAppInfo().catch(remember));
    const bundleId = (payload as { value?: { bundleId?: unknown } } | null | undefined)?.value?.bundleId;
    return typeof bundleId === 'string' && bundleId !== '' ? { kind: 'bundle', bundleId } : { kind: 'unlabelled' };
  }

  /**
   * iOS's system alert in one SHORT `/source` (D54, ADR 0032's D54 amendment). WdaServer.quickSourceIfUp — its own 2 s
   * budget, no start, no /status probe, no restart, unlike read(): an aid to the reply, never a recovery. WDA not up →
   * undefined, no call; a failed read throws as WDA said it (the wait then gives its note); an answer that is not our
   * runner's throws too, and that start is given up (its xcodebuild killed, WdaServer.ownAnswer); released → the
   * released error. Leaves `failedAsk` alone: this read proves nothing about the ask.
   */
  async systemAlert(): Promise<SystemAlert | undefined> {
    const payload = await this.guarded(() => this.server.quickSourceIfUp());
    return payload === undefined ? undefined : alertInWda(parseWdaSourceValue(payload));
  }

  /**
   * Types `text` into whatever holds keyboard focus through WebDriverAgent (D43, ADR 0037's D43 amendment):
   * WdaServer.keys — on the session its WDA start opened, never sent again (a lost session gives that start up; a request
   * that did not complete may have typed part of the text).
   * Starts WDA when it is not up, as read() does. Released → the released error, nothing sent; a failure after dispose
   * is the release, as `guarded`.
   */
  typeWide(text: string): Promise<void> {
    return this.guarded(() => this.server.keys(text));
  }

  /**
   * `call` on the server, unless the source is released: released → the released error, and `call` never runs, so a
   * released source starts no WdaServer for a deselected simulator (the 0.8.1 orphan). A failure of `call` after a
   * dispose is the release, its error kept only as the cause: a select_device during run_flow lands while a read is
   * inside /source or still bringing the server up, and WdaServer then words the failure as its own ("the process is
   * exiting", "stopped during startup"), naming neither the deselection nor how to recover. A failure before any
   * dispose is WDA's, thrown as it is.
   */
  private async guarded<T>(call: () => Promise<T>): Promise<T> {
    if (this.disposed) throw this.released();
    try {
      return await call();
    } catch (err) {
      if (this.disposed) throw this.released(err);
      throw err;
    }
  }

  private released(cause?: unknown): Error {
    return new TreeSourceReleasedError(
      `The WebDriverAgent tree source for simulator ${this.udid} has been released — ` +
        'this simulator was deselected or averi is shutting down; select the device again and rerun',
      cause === undefined ? undefined : { cause },
    );
  }

  dispose(): Promise<void> {
    this.disposed = true;
    return this.server.shutdown();
  }
}
