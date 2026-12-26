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

/** Measured, not chosen. ADR 0040. */
export const WDA_SETTLE_CADENCE_MS = 300;

const SPRINGBOARD_REREAD_MS = 200;

/**
 * Longer than a caller's pause before it tries again (500 ms at most), so a retry does not wait the whole bound anew.
 */
const SPENT_WAIT_KEPT_MS = 2_000;

/** A build takes minutes, so it never runs inside a launch; a failed check counts as not cached. ADR 0046. */
export async function mayStartBeforeLaunch(wda: { buildCached(): Promise<boolean> }, released: () => boolean): Promise<boolean> {
  return (await wda.buildCached().catch(() => false)) && !released();
}

class TreeSourceReleasedError extends Error {}

/**
 * Terminal after `dispose()`: a flow may still hold this source when select_device lands, and a fresh server would then
 * serve the deselected simulator with nothing left to stop it.
 */
export class WdaTreeSource implements IosTreeSource {
  readonly kind = 'wda' as const;
  readonly settleCadenceMs = WDA_SETTLE_CADENCE_MS;
  readonly typeable = WDA_TYPEABLE;
  private readonly udid: string;
  private readonly server: WdaServer;
  private disposed = false;
  /**
   * A runner that failed this ask is not asked again until it answers a read or is restarted, so a wedged one does not
   * cost every launch the full budget.
   */
  private failedAsk: { generation: number; error: unknown } | undefined;

  private spentWait: { generation: number | undefined; bundleId: string; since: number; last: number } | undefined;

  constructor(opts: WdaServerOptions) {
    this.udid = opts.udid;
    this.server = new WdaServer(opts);
  }

  /**
   * WebDriverAgent can answer SpringBoard's tree while an app fills the screen, mostly just after a start. It must
   * fail, not be returned: every `absent:` would pass on it. ADR 0046.
   */
  async read(): Promise<UiNode> {
    const started = monotonicNow();
    let wait: { generation: number | undefined; since: number } | undefined;
    for (;;) {
      const payload = await this.guarded(() => this.server.source());
      this.failedAsk = undefined;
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

  bringUp(): Promise<void> {
    return this.guarded(() => this.server.ensureRunning());
  }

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

  buildCached(): Promise<boolean> {
    return this.server.isBuilt();
  }

  /**
   * Sessionless WDA reads lag an app switch, and `/wda/activeAppInfo` resolves the app as `/source` does, so it answers
   * for the next read. A WDA that is not up is declined, never started: a first build takes minutes. ADR 0032.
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

  /** Never starts or restarts WDA. Leaves `failedAsk` alone: this read proves nothing about that ask. */
  async systemAlert(): Promise<SystemAlert | undefined> {
    const payload = await this.guarded(() => this.server.quickSourceIfUp());
    return payload === undefined ? undefined : alertInWda(parseWdaSourceValue(payload));
  }

  typeWide(text: string): Promise<void> {
    return this.guarded(() => this.server.keys(text));
  }

  /** A failure after `dispose()` is reported as the release: the server's own error would not name the deselection. */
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
