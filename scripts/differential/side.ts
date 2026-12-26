import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DeviceAdapter, UiNode } from '../../src/adapters/types.js';
import type { AdapterFactory, AdapterRegistry } from '../../src/mcp/registry.js';
import type { DeviceDiscovery } from '../../src/adapters/discovery.js';
import type { createAveriServer } from '../../src/mcp/tools.js';
import type { IosAdapter } from '../../src/adapters/ios.js';
import type { IosTreeSourceSetting } from '../../src/adapters/ios-node.js';
import type { IosTreeSourceDeps } from '../../src/adapters/ios-tree-source.js';
import type { Recording } from './corpus.js';
import { logCall, useDevice, type DeviceProfile } from './fake-device.js';
import { RecordedTreeSource } from './recorded-source.js';

/**
 * Only the tool interface and the adapter seam are taken from a side, so a refactor inside averi needs no change here.
 * The types are this checkout's; an older side is held to them only structurally.
 */
export interface Side {
  root: string;
  createAveriServer: typeof createAveriServer;
  defaultFactory: AdapterFactory;
  IosAdapter: new (opts: ConstructorParameters<typeof IosAdapter>[0]) => DeviceAdapter;
  parseWdaSourceValue: (value: unknown) => UiNode;
  asksWdaBundle: boolean;
  /** An older side's constructor takes the factory alone and lists devices through an unbound adapter. */
  registry(deps: { factory: AdapterFactory; discovery: Listing }): AdapterRegistry;
  liveIos?: LiveIos;
}

export type LiveIosWiring = 'registry-helper-on' | 'registry-helper-off' | 'fallback';

export interface LiveIos {
  adapter(udid: string, kind: IosTreeSourceSetting, deps: LiveIosDeps): DeviceAdapter;
  wiring: LiveIosWiring;
  switchReadBy?: 'side' | 'inline';
}

export type LiveIosDeps = Pick<IosTreeSourceDeps, 'port' | 'derivedDataPath'>;

export function liveIosLine(live: LiveIos | undefined): string {
  if (live === undefined) return 'none — no registry.ts#iosAdapterFor nor src/adapters/ios-tree-source.ts#createIosTreeSource in this side';
  if (live.wiring === 'fallback') {
    return 'no registry.ts#iosAdapterFor in this side — IosAdapter over its createIosTreeSource, no idb helper: every idb call the CLI';
  }
  const reader = live.switchReadBy === 'side' ? "the side's idb-helper.ts#idbHelperDisabled" : 'AVERI_IDB_HELPER read by side.ts: the side has no idbHelperDisabled';
  return live.wiring === 'registry-helper-off'
    ? `registry.ts#iosAdapterFor — the server's iOS wiring, its idb helper off (AVERI_IDB_HELPER=off; ${reader}): every idb call the CLI`
    : `registry.ts#iosAdapterFor — the server's iOS wiring, its idb helper on (ADR 0032; ${reader})`;
}

function liveIosOf(
  registry: Record<string, unknown>,
  treeSource: Record<string, unknown>,
  idbHelper: Record<string, unknown>,
  Ios: Side['IosAdapter'],
): LiveIos | undefined {
  if (typeof registry.iosAdapterFor === 'function') {
    const own = typeof idbHelper.idbHelperDisabled === 'function' ? (idbHelper.idbHelperDisabled as () => boolean) : undefined;
    const off = own !== undefined ? own() : process.env.AVERI_IDB_HELPER === 'off';
    return {
      adapter: registry.iosAdapterFor as LiveIos['adapter'],
      wiring: off ? 'registry-helper-off' : 'registry-helper-on',
      switchReadBy: own !== undefined ? 'side' : 'inline',
    };
  }
  if (typeof treeSource.createIosTreeSource !== 'function') return undefined;
  type Source = ConstructorParameters<Side['IosAdapter']>[0]['treeSource'];
  type Create = (kind: IosTreeSourceSetting, udid: string, deps: LiveIosDeps) => Source;
  const create = treeSource.createIosTreeSource as Create;
  return { adapter: (udid, kind, deps) => new Ios({ udid, treeSource: create(kind, udid, deps) }), wiring: 'fallback' };
}

export type Listing = DeviceDiscovery['list'];

type DiscoveryOver = typeof import('../../src/adapters/discovery.js').discoveryOver;

/**
 * Both a function and an object with `list` and `check`: an older side takes a plain function. Delete once no replayed
 * side lacks discoveryOver.
 */
function discoveryFor(listing: Listing, over: DiscoveryOver | undefined): Listing & DeviceDiscovery {
  const shaped: DeviceDiscovery = over?.(listing) ?? {
    list: listing,
    check: () => Promise.reject(new Error('side.ts: this side has no discoveryOver, so nothing asks check')),
  };
  return Object.assign((platform: Parameters<Listing>[0], opts?: Parameters<Listing>[1]) => listing(platform, opts), shaped);
}

export async function loadSide(root: string): Promise<Side> {
  const at = async (path: string, names: readonly string[]): Promise<Record<string, unknown>> => {
    const mod = (await import(pathToFileURL(resolve(root, path)).href)) as Record<string, unknown>;
    for (const name of names) if (typeof mod[name] !== 'function') throw new Error(`side ${root}: ${path} has no export ${name}`);
    return mod;
  };
  const [tools, registry, ios, wda] = await Promise.all([
    at('src/mcp/tools.ts', ['createAveriServer']),
    at('src/mcp/registry.ts', ['AdapterRegistry', 'defaultFactory']),
    at('src/adapters/ios.ts', ['IosAdapter']),
    at('src/adapters/wda-source.ts', ['parseWdaSourceValue']),
  ]);
  /** A module an older side may lack. */
  const optional = async (path: string): Promise<Record<string, unknown>> =>
    (await import(pathToFileURL(resolve(root, path)).href).catch(() => ({}))) as Record<string, unknown>;
  const [treeSource, wdaServer, discovery, idbHelper] = await Promise.all([
    optional('src/adapters/ios-tree-source.ts'),
    optional('src/adapters/wda.ts'),
    optional('src/adapters/discovery.ts'),
    optional('src/adapters/idb-helper.ts'),
  ]);
  const over = typeof discovery.discoveryOver === 'function' ? (discovery.discoveryOver as DiscoveryOver) : undefined;
  const Registry = registry.AdapterRegistry as new (deps: { factory: AdapterFactory; discovery: DeviceDiscovery }) => AdapterRegistry;
  const discoverySeam = await takesDeps(Registry);
  const liveIos = liveIosOf(registry, treeSource, idbHelper, ios.IosAdapter as Side['IosAdapter']);
  return {
    root: resolve(root),
    createAveriServer: tools.createAveriServer as Side['createAveriServer'],
    defaultFactory: registry.defaultFactory as Side['defaultFactory'],
    IosAdapter: ios.IosAdapter as Side['IosAdapter'],
    parseWdaSourceValue: wda.parseWdaSourceValue as Side['parseWdaSourceValue'],
    asksWdaBundle: typeof (wdaServer.WdaServer as { prototype?: Record<string, unknown> } | undefined)?.prototype?.activeAppInfo === 'function',
    ...(liveIos !== undefined && { liveIos }),
    registry: (deps) => {
      if (discoverySeam) return new Registry({ factory: deps.factory, discovery: discoveryFor(deps.discovery, over) });
      const legacy = Registry as unknown as new (factory: AdapterFactory) => AdapterRegistry;
      return new legacy((platform, deviceId, opts) =>
        deviceId === undefined ? ({ listDevices: () => deps.discovery(platform) } as unknown as DeviceAdapter) : deps.factory(platform, deviceId, opts),
      );
    },
  };
}

/**
 * The old constructor keeps the object as its factory and its listing calls it, a TypeError: the discovery is never
 * asked.
 */
export async function takesDeps(Registry: new (deps: { factory: AdapterFactory; discovery: DeviceDiscovery }) => AdapterRegistry): Promise<boolean> {
  let asked = false;
  const probe = new Registry({
    factory: () => {
      throw new Error('side.ts: the registry probe builds no adapter');
    },
    discovery: discoveryFor(async () => {
      asked = true;
      return [];
    }, undefined),
  });
  try {
    await probe.listAll();
  } catch {
    // the old constructor's listing: `this.factory is not a function`
  }
  return asked;
}

export const IOS_UDID = 'differential-simulator';
export const ANDROID_SERIAL = 'emulator-differential';

/** Android has no tree-source seam: a normalized tree replaces the adapter's own read. */
export function recordedAdapter(side: Side, recording: Recording, profile: DeviceProfile): DeviceAdapter {
  const raw = recording.form === 'raw';
  useDevice({
    ...profile,
    ...(raw && recording.source === 'idb' && { idbPayload: recording.payload }),
    ...(raw && recording.source === 'uiautomator' && { dumpXml: recording.payload }),
  });
  if (recording.platform === 'ios') {
    if (raw && recording.source === 'idb') return side.defaultFactory('ios', IOS_UDID, { treeSource: 'idb' });
    return new side.IosAdapter({ udid: IOS_UDID, treeSource: new RecordedTreeSource(recording, side.parseWdaSourceValue, logCall, side.asksWdaBundle) });
  }
  const adapter = side.defaultFactory('android', ANDROID_SERIAL);
  if (raw) return adapter;
  return servingTree(adapter, recording.payload);
}

function servingTree(adapter: DeviceAdapter, payload: string): DeviceAdapter {
  return new Proxy(adapter, {
    get(target, prop) {
      if (prop === 'uiTree') {
        return async () => {
          logCall('uiautomator tree read (normalized)');
          return JSON.parse(payload) as UiNode;
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
