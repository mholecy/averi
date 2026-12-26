import { errorMessage } from '../util/error-message.js';
import type { IosTreeSourceKind } from './ios-node.js';
import type { Typeable } from './typeable.js';
import { mayStartBeforeLaunch } from './wda-tree-source.js';
import type { ApplicationLabel, IosTreeSource } from './ios-tree-source.js';
import type { SystemAlert, TreeSourceFallback, UiNode } from './types.js';
import { idbTypingRefusal } from './ios-typing.js';

export const idbFallbackNote = (reason: string): string =>
  `read through idb: WebDriverAgent did not come up (${reason}; select_device again to retry) and idb lists no ` +
  'presented layer or scroll clip — a layer over the target or a clip cutting it was not judged';

const NO_REASON = 'no reason given';

const REASON_MAX = 80;

export function fallbackReason(err: unknown): string {
  const clause = errorMessage(err).split(/ — |\. |, | \(|: |\n/)[0].trim();
  if (clause === '') return NO_REASON;
  return clause.length <= REASON_MAX ? clause : `${clause.slice(0, REASON_MAX - 1)}…`;
}

export type WdaSide = IosTreeSource & { bringUp(): Promise<void>; buildCached(): Promise<boolean> };

/**
 * WebDriverAgent when it comes up, else idb: chosen once and kept, never two trees reconciled. A later WDA failure is
 * WDA's error, not a switch to idb. docs/adr/0046-the-ios-tree-source-is-webdriveragent-when-it-comes-up.md
 */
export class AutoTreeSource implements IosTreeSource {
  private readonly wda: WdaSide;
  private readonly idb: IosTreeSource;
  private chosen: IosTreeSource | undefined;
  private choosing: Promise<IosTreeSource> | undefined;
  private fellBack: { readonly fallback: TreeSourceFallback; readonly typeable: Typeable } | undefined;
  private wdaReleased: Promise<void> | undefined;
  private disposed = false;

  constructor(opts: { wda: WdaSide; idb: IosTreeSource }) {
    this.wda = opts.wda;
    this.idb = opts.idb;
  }

  get kind(): IosTreeSourceKind {
    return this.chosen === this.wda ? 'wda' : 'idb';
  }

  get settleCadenceMs(): number | undefined {
    return this.chosen?.settleCadenceMs;
  }

  get fallback(): TreeSourceFallback | undefined {
    return this.fellBack?.fallback;
  }

  get typeable(): Typeable {
    return this.fellBack?.typeable ?? this.wda.typeable;
  }

  async typeWide(text: string): Promise<void> {
    await this.source();
    if (this.fellBack === undefined) return this.wda.typeWide(text);
    throw new Error(idbTypingRefusal(text, this.fellBack.typeable));
  }

  async read(): Promise<UiNode> {
    return (await this.source()).read();
  }

  async startBeforeLaunch(bundleId: string): Promise<void> {
    if (this.disposed) return;
    if (this.chosen !== undefined) return this.chosen === this.wda ? this.wda.startBeforeLaunch?.(bundleId) : undefined;
    if (this.choosing === undefined && !(await mayStartBeforeLaunch(this.wda, () => this.disposed))) return;
    await this.source();
  }

  applicationLabel(): Promise<ApplicationLabel> {
    return (this.chosen ?? this.idb).applicationLabel();
  }

  async systemAlert(): Promise<SystemAlert | undefined> {
    return this.chosen === this.wda ? this.wda.systemAlert?.() : undefined;
  }

  private source(): Promise<IosTreeSource> {
    if (this.chosen !== undefined) return Promise.resolve(this.chosen);
    this.choosing ??= this.choose();
    return this.choosing;
  }

  private async choose(): Promise<IosTreeSource> {
    try {
      await this.wda.bringUp();
      this.chosen = this.wda;
    } catch (err) {
      // Released mid-choice is no fallback.
      if (this.disposed) throw err;
      console.error(
        "averi: treeSource auto — WebDriverAgent did not come up, so this simulator's tree is read through idb: " +
          errorMessage(err),
      );
      const note = idbFallbackNote(fallbackReason(err));
      this.fellBack = { fallback: { note }, typeable: { ...this.idb.typeable, note } };
      this.wdaReleased = this.wda.dispose().catch(() => undefined);
      this.chosen = this.idb;
    }
    return this.chosen;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([this.wdaReleased ?? this.wda.dispose(), this.idb.dispose()]);
  }
}
