import { AndroidAdapter } from '../adapters/android.js';
import { AndroidReader } from '../adapters/android-reader.js';
import { IosAdapter } from '../adapters/ios.js';
import { DEFAULT_IOS_TREE_SOURCE, type IosTreeSourceSetting } from '../adapters/ios-node.js';
import { createIosTreeSource, type IosTreeSourceDeps } from '../adapters/ios-tree-source.js';
import { IdbHelper } from '../adapters/idb-helper.js';
import { androidUnusable, defaultDiscovery, type DeviceDiscovery, type ListOpts } from '../adapters/discovery.js';
import type { Device, DeviceAdapter, Platform } from '../adapters/types.js';
import { drawnOverStrip } from '../ui-tree/draw-order.js';
import { throwIfCancelled, uncut } from '../util/cancellation.js';

function unusableNamed(device: Device | undefined): string | undefined {
  const why = device === undefined ? undefined : androidUnusable(device);
  return why === undefined || device === undefined ? undefined : `"${device.id}" ${why}`;
}

/**
 * Required by `get` even when empty: a call that forgot the project's tree source would get a second adapter.
 * docs/adr/0032
 */
export interface AdapterOpts {
  treeSource?: IosTreeSourceSetting;
}

export type AdapterFactory = (
  platform: Platform,
  deviceId: string,
  opts?: AdapterOpts,
) => DeviceAdapter;

export const defaultFactory: AdapterFactory = (platform, deviceId, opts) => {
  if (platform === 'android') return new AndroidAdapter({ serial: deviceId, drawnOverStrip, reader: new AndroidReader({ serial: deviceId }) });
  return iosAdapterFor(deviceId, opts?.treeSource ?? DEFAULT_IOS_TREE_SOURCE);
};

export function iosAdapterFor(
  udid: string,
  kind: IosTreeSourceSetting,
  deps: Omit<IosTreeSourceDeps, 'idbHelper'> = {},
): IosAdapter {
  const idbHelper = new IdbHelper();
  return new IosAdapter({ udid, treeSource: createIosTreeSource(kind, udid, { ...deps, idbHelper }), idbHelper });
}

/** Android has no tree source: a stray value must not fork its cache. */
function kindFor(platform: Platform, opts: AdapterOpts): IosTreeSourceSetting | undefined {
  return platform === 'ios' ? opts.treeSource ?? DEFAULT_IOS_TREE_SOURCE : undefined;
}

export interface RegistryDeps {
  factory: AdapterFactory;
  discovery: DeviceDiscovery;
}

export const defaultRegistryDeps: Readonly<RegistryDeps> = {
  factory: defaultFactory,
  discovery: defaultDiscovery,
};

/**
 * The async wrapper turns a synchronous throw into a rejection. Uncut: a cancelled select_device must still stop a
 * WebDriverAgent.
 */
const disposeQuietly = (adapter: DeviceAdapter): Promise<void> =>
  uncut(async () => adapter.dispose?.()).catch(() => undefined);

/**
 * Adapters are cached per platform, device and tree-source kind, not reconfigured, so concurrent calls with different
 * configs cannot race over one adapter.
 */
export class AdapterRegistry {
  private bindings = new Map<Platform, { deviceId: string; pinned: boolean }>();
  private closed = false;
  /** The key is JSON: a device id may contain ':' (adb over TCP). */
  private adapters = new Map<string, { platform: Platform; deviceId: string; adapter: DeviceAdapter }>();
  /** Disposals nobody awaits; `shutdown` waits for them. */
  private evictions = new Set<Promise<void>>();

  private readonly factory: AdapterFactory;
  private readonly discovery: DeviceDiscovery;

  /** Both dependencies or neither: a fake factory beside the default discovery would run adb and simctl on the host. */
  constructor(deps: RegistryDeps = defaultRegistryDeps) {
    this.factory = deps.factory;
    this.discovery = deps.discovery;
  }

  async listAll(): Promise<Device[]> {
    const [android, ios] = await Promise.all([
      this.probe('android').catch(() => [] as Device[]),
      this.probe('ios').catch(() => [] as Device[]),
    ]);
    return [...android, ...ios];
  }

  boundId(platform: Platform): string | undefined {
    return this.bindings.get(platform)?.deviceId;
  }

  /**
   * Selecting the bound device again drops an adapter that fell back to idb, so the next call tries WebDriverAgent
   * again.
   */
  async select(platform: Platform, deviceId: string): Promise<Device> {
    this.assertOpen();
    const devices = await this.probe(platform);
    const device = devices.find((d) => d.id === deviceId);
    if (!device) {
      const known = devices.map((d) => `${d.id} (${d.state})`).join(', ') || 'none';
      throw new Error(`Unknown ${platform} device "${deviceId}" — known: ${known}`);
    }
    if (device.state !== 'booted') {
      const unusable = unusableNamed(device);
      throw new Error(unusable === undefined ? `Device "${deviceId}" is ${device.state} — boot it first` : `Android device ${unusable}`);
    }
    this.assertOpen(); // Again after the await: a shutdown during the probe must not leave a binding behind.
    throwIfCancelled();
    const previous = this.bindings.get(platform);
    if (previous && previous.deviceId !== deviceId) this.evict(platform, previous.deviceId);
    else this.evict(platform, deviceId, (adapter) => adapter.fallback !== undefined);
    this.bindings.set(platform, { deviceId, pinned: true });
    return device;
  }

  async get(platform: Platform, opts: AdapterOpts): Promise<DeviceAdapter> {
    this.assertOpen();
    const binding = this.bindings.get(platform);
    if (binding) {
      const bound = await this.discovery.check(platform, binding.deviceId);
      // A `select` during the check may have disposed this device's adapter: do not cache it again. Every binding is a
      // fresh object, so identity tells.
      if (this.bindings.get(platform) !== binding) return this.get(platform, opts);
      if (bound.usable) return this.adapterFor(platform, binding.deviceId, opts);
      if (binding.pinned) {
        const unusable = unusableNamed(bound.listed);
        throw new Error(
          unusable === undefined
            ? `Selected ${platform} device "${binding.deviceId}" is no longer booted — ` +
              'reboot it or select_device another one'
            : `Selected ${platform} device ${unusable} Or select_device another one.`,
        );
      }
      this.bindings.delete(platform);
      this.evict(platform, binding.deviceId);
    }

    const devices = await this.probe(platform, { versions: false });
    const booted = devices.filter((d) => d.state === 'booted');
    // A `select` that landed during the probe owns the binding.
    if (this.bindings.get(platform) !== undefined) return this.get(platform, opts);
    if (booted.length === 0) {
      const unusable = devices.flatMap((d) => unusableNamed(d) ?? []);
      if (unusable.length > 0) {
        throw new Error(`No usable Android emulator/device found (adb devices): ${unusable.join(' ')}`);
      }
      throw new Error(
        platform === 'android'
          ? 'No booted Android emulator/device found (adb devices)'
          : 'No booted iOS simulator found (xcrun simctl list)',
      );
    }
    this.assertOpen(); // Again after the await, as in `select`.
    this.bindings.set(platform, { deviceId: booted[0].id, pinned: false });
    return this.adapterFor(platform, booted[0].id, opts);
  }

  private adapterFor(platform: Platform, deviceId: string, opts: AdapterOpts): DeviceAdapter {
    // Unreachable while the callers check again after their awaits. Kept, as an adapter cached after `shutdown` is
    // never disposed.
    this.assertOpen();
    const kind = kindFor(platform, opts);
    const key = JSON.stringify([platform, deviceId, kind ?? null]);
    let entry = this.adapters.get(key);
    if (!entry) {
      const adapter = this.factory(platform, deviceId, kind === undefined ? undefined : { treeSource: kind });
      entry = { platform, deviceId, adapter };
      this.adapters.set(key, entry);
    }
    return entry.adapter;
  }

  private evict(platform: Platform, deviceId: string, only: (adapter: DeviceAdapter) => boolean = () => true): void {
    for (const [key, entry] of this.adapters) {
      if (entry.platform === platform && entry.deviceId === deviceId && only(entry.adapter)) {
        this.adapters.delete(key);
        const disposal = disposeQuietly(entry.adapter);
        this.evictions.add(disposal);
        void disposal.then(() => this.evictions.delete(disposal));
      }
    }
  }

  /**
   * Waits until the WebDriverAgents have stopped; the caller bounds the wait.
   * docs/bugs/2026-09-18-wda-orphan-after-server-restart.md
   */
  async shutdown(): Promise<void> {
    this.closed = true;
    const entries = [...this.adapters.values()];
    this.adapters.clear();
    this.bindings.clear();
    await Promise.all([...entries.map((e) => disposeQuietly(e.adapter)), ...this.evictions]);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('averi is shutting down — no device work is accepted any more');
  }

  /**
   * `async`, so a discovery that throws synchronously rejects and `listAll` catches it. Not cached: a stale "booted"
   * would hand out an adapter for a device that is gone.
   */
  private async probe(platform: Platform, opts?: ListOpts): Promise<Device[]> {
    return this.discovery.list(platform, opts);
  }
}
