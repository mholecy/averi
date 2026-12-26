import { markIdbDialect, type ApplicationLabel, type IosTreeSource } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { markWdaDialect } from '../../src/adapters/wda-source.js';
import { IDB_TYPEABLE, idbTypingRefusal } from '../../src/adapters/ios-typing.js';
import type { Recording } from './corpus.js';
import { REPLAYED_APP } from './fake-device.js';

/**
 * Takes the side's parser as an argument: it must work against an older side that predates it. Every read is a fresh
 * graph, since the layers above write into nodes.
 */
export class RecordedTreeSource implements IosTreeSource {
  readonly kind: 'wda' | 'idb';
  readonly typeable = IDB_TYPEABLE;

  constructor(
    private readonly recording: Recording,
    private readonly parseWdaSourceValue: (value: unknown) => UiNode,
    private readonly onRead: (what: string) => void = () => {},
    /** False for a side whose WdaTreeSource names no bundle: its launch wait cannot match one. */
    private readonly asksWdaBundle: boolean = false,
  ) {
    if (recording.platform !== 'ios' || recording.source === 'uiautomator') {
      throw new Error(`RecordedTreeSource replays iOS trees; ${recording.id} is ${recording.platform} ${recording.source}`);
    }
    if (recording.form === 'raw' && recording.source === 'idb') {
      throw new Error(`RecordedTreeSource: ${recording.id} is a raw idb payload — replay it through IdbTreeSource over the fake device`);
    }
    this.kind = recording.source;
  }

  async read(): Promise<UiNode> {
    this.onRead(`${this.kind} tree read (${this.recording.form})`);
    const value: unknown = JSON.parse(this.recording.payload);
    if (this.recording.form === 'raw') return this.parseWdaSourceValue(value);
    return this.kind === 'wda' ? markWdaDialect(value as UiNode) : markIdbDialect(value as UiNode);
  }

  async applicationLabel(): Promise<ApplicationLabel> {
    if (this.kind === 'idb') return { kind: 'unlabelled' };
    return this.asksWdaBundle ? { kind: 'bundle', bundleId: REPLAYED_APP } : { kind: 'declined' };
  }

  async typeWide(text: string): Promise<void> {
    throw new Error(idbTypingRefusal(text));
  }

  async dispose(): Promise<void> {}
}
