import { describe, expect, it } from 'vitest';
import { AndroidReader } from '../../src/adapters/android-reader.js';
import { AdapterRegistry, defaultFactory, defaultRegistryDeps, type AdapterOpts } from '../../src/mcp/registry.js';
import { defaultDiscovery, discoveryOver } from '../../src/adapters/discovery.js';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { IosAdapter } from '../../src/adapters/ios.js';
import { resetWdaPortAllocatorForTests, wdaPortFor } from '../../src/adapters/wda.js';
import type { Device, DeviceAdapter, Platform } from '../../src/adapters/types.js';
import { FakeAdapter } from '../helpers/fake.js';
import { device, recordingListing } from '../helpers/listing.js';

/**
 * A registry over a device list that is mutable mid-test (devices boot and
 * vanish) — discovery is the real `discoveryOver` over a `recordingListing`,
 * so the bound check keeps its real steps; no adapter is built to ask it.
 * `onProbe` gates the listing — lets a test freeze a probe mid-flight.
 * `probes` records each listing's platform; `versions`, whether it asked for
 * OS versions. `iosBooted`
 * is the check's D22 proof (the bound simulator's device.plist): left out,
 * discovery is built without one; `plistReads` records each udid it was
 * asked about.
 */
function makeRegistry(devices: Device[], onProbe?: () => Promise<void> | void, iosBooted?: (udid: string) => Promise<boolean>) {
  const bound: string[] = [];
  const created: FakeAdapter[] = [];
  // Records what the registry asked for: `id+kind` on ios (the registry
  // resolves the kind before calling, so the default is spelled out), a bare
  // id on android (no tree source there).
  const factory = (platform: Platform, deviceId: string, opts?: AdapterOpts): DeviceAdapter => {
    bound.push(opts?.treeSource === undefined ? deviceId : `${deviceId}+${opts.treeSource}`);
    const adapter = new FakeAdapter({}, 'none');
    created.push(adapter);
    return adapter;
  };
  const { listing, platforms: probes, versions } = recordingListing(devices, onProbe);
  const plistReads: string[] = [];
  const discovery = discoveryOver(listing, iosBooted === undefined ? undefined : (udid) => (plistReads.push(udid), iosBooted(udid)));
  const registry = new AdapterRegistry({ factory, discovery });
  return { registry, bound, created, devices, probes, versions, plistReads };
}

describe('AdapterRegistry', () => {
  it('lists through discovery alone — no adapter is built to ask which devices exist', async () => {
    const { registry, created, probes } = makeRegistry([device('phone'), device('sim', 'booted', 'ios')]);
    expect((await registry.listAll()).map((d) => d.id)).toEqual(['phone', 'sim']);
    expect(probes.sort()).toEqual(['android', 'ios']);
    expect(created).toEqual([]);
  });

  it('a platform whose discovery throws (adb or xcrun missing) lists nothing; the other still lists', async () => {
    const discovery = discoveryOver(async (platform) => {
      if (platform === 'android') throw new Error('spawn adb ENOENT');
      return [device('sim', 'booted', 'ios')];
    });
    const registry = new AdapterRegistry({ factory: () => new FakeAdapter({}, 'none'), discovery });
    expect((await registry.listAll()).map((d) => d.id)).toEqual(['sim']);
    // A discovery that throws SYNCHRONOUSLY is the same event, not an escape from listAll.
    const throwsSync = discoveryOver((platform) => {
      if (platform === 'ios') throw new Error('xcrun not found');
      return Promise.resolve([device('phone')]);
    });
    const sync = new AdapterRegistry({ factory: () => new FakeAdapter({}, 'none'), discovery: throwsSync });
    expect((await sync.listAll()).map((d) => d.id)).toEqual(['phone']);
  });

  it('no booted device in the listing: each platform says where it looked, and nothing is built', async () => {
    const { registry, created } = makeRegistry([device('sim', 'offline', 'ios')]);
    await expect(registry.get('android', {})).rejects.toThrow('No booted Android emulator/device found (adb devices)');
    await expect(registry.get('ios', {})).rejects.toThrow('No booted iOS simulator found (xcrun simctl list)');
    expect(created).toEqual([]);
  });

  it('get() resolves the device through discovery and builds ONE adapter, bound to it — every call asks discovery again', async () => {
    const { registry, bound, created, probes } = makeRegistry([device('offline-one', 'offline'), device('phone')]);
    const adapter = await registry.get('android', {});
    expect(created).toEqual([adapter]);
    expect(bound).toEqual(['phone']);
    expect(probes).toEqual(['android']);
    expect(await registry.get('android', {})).toBe(adapter); // cached, but the binding is re-checked
    expect(probes).toEqual(['android', 'android']);
  });

  // D13: get() runs on every tool call, and reads nothing but
  // ids and states — on Android a version is a getprop per attached device.
  it('get() lists without OS versions, on both its paths; select() and listAll() still ask for them', async () => {
    const { registry, versions } = makeRegistry([device('phone'), device('sim', 'booted', 'ios')]);
    await registry.get('android', {}); // unbound: the auto-pick's listing
    await registry.get('android', {}); // bound: the still-booted check
    expect(versions).toEqual([false, false]);
    versions.length = 0;
    await registry.select('android', 'phone');
    expect(versions).toEqual([true]);
    versions.length = 0;
    await registry.listAll();
    expect(versions).toEqual([true, true]);
  });

  it('binds to the first booted device when nothing is selected', async () => {
    const { registry, bound } = makeRegistry([device('watch-emulator'), device('phone')]);
    await registry.get('android', {});
    expect(bound).toEqual(['watch-emulator']);
    expect(registry.boundId('android')).toBe('watch-emulator');
  });

  it('select pins a specific booted device and get honors it', async () => {
    const { registry, bound } = makeRegistry([device('watch-emulator'), device('phone')]);
    const selected = await registry.select('android', 'phone');
    expect(selected.id).toBe('phone');
    await registry.get('android', {});
    expect(bound).toEqual(['phone']);
  });

  it('select rejects an unknown device and lists the known ones', async () => {
    const { registry } = makeRegistry([device('phone')]);
    await expect(registry.select('android', 'nope')).rejects.toThrow(/known: phone \(booted\)/);
  });

  it('select rejects an offline device', async () => {
    const { registry } = makeRegistry([device('phone', 'offline')]);
    await expect(registry.select('android', 'phone')).rejects.toThrow(/offline/);
  });

  // C5: adb lists a phone waiting on its RSA prompt as `unauthorized`, and a
  // transport it cannot talk to as `offline`. The reply names the device and
  // the state, and says what to do — the wording is
  // adapters/discovery.ts#androidUnusable's, pinned there.
  describe('an Android device adb lists but cannot drive is named, with what to do — never picked', () => {
    const UNAUTHORIZED = /"R58M123" is unauthorized: .*accept the "Allow USB debugging\?" prompt.*`adb kill-server`/;
    const OFFLINE = /"emulator-5556" is offline: adb sees it but cannot talk to it\..*`adb kill-server && adb start-server`/;

    it('auto-pick with only an unauthorized device: named, not "no booted device", nothing built or bound', async () => {
      const { registry, created } = makeRegistry([device('R58M123', 'unauthorized')]);
      const err = await registry.get('android', {}).then(() => undefined, (e: Error) => e);
      expect(err?.message).toMatch(/^No usable Android emulator\/device found \(adb devices\): "R58M123" is unauthorized: /);
      expect(err?.message).toMatch(UNAUTHORIZED);
      expect(created).toEqual([]);
      expect(registry.boundId('android')).toBeUndefined();
    });

    it('auto-pick with an unauthorized and an offline device names both', async () => {
      const { registry } = makeRegistry([device('R58M123', 'unauthorized'), device('emulator-5556', 'offline')]);
      const err = await registry.get('android', {}).then(() => undefined, (e: Error) => e);
      expect(err?.message).toMatch(UNAUTHORIZED);
      expect(err?.message).toMatch(OFFLINE);
    });

    it('auto-pick passes over an unauthorized device listed first and binds the booted one', async () => {
      const { registry, bound } = makeRegistry([device('R58M123', 'unauthorized'), device('phone')]);
      await registry.get('android', {});
      expect(bound).toEqual(['phone']);
    });

    it('select_device on an unauthorized device refuses, naming the state and the remedy', async () => {
      const { registry } = makeRegistry([device('R58M123', 'unauthorized')]);
      await expect(registry.select('android', 'R58M123')).rejects.toThrow(/^Android device "R58M123" is unauthorized: /);
      await expect(registry.select('android', 'R58M123')).rejects.toThrow(UNAUTHORIZED);
      expect(registry.boundId('android')).toBeUndefined();
    });

    it('select_device on an offline Android device says offline and what to do, not "boot it first"', async () => {
      const { registry } = makeRegistry([device('emulator-5556', 'offline')]);
      const err = await registry.select('android', 'emulator-5556').then(() => undefined, (e: Error) => e);
      expect(err?.message).toMatch(/^Android device "emulator-5556" is offline: /);
      expect(err?.message).toMatch(OFFLINE);
      expect(err?.message).not.toContain('boot it first');
    });

    it('a PINNED device turning unauthorized (a revoked key) or offline says so, not "no longer booted"', async () => {
      const { registry, devices } = makeRegistry([device('R58M123'), device('emulator-5556')]);
      await registry.select('android', 'R58M123');
      devices[0] = device('R58M123', 'unauthorized');
      const err = await registry.get('android', {}).then(() => undefined, (e: Error) => e);
      expect(err?.message).toMatch(/^Selected android device "R58M123" is unauthorized: /);
      expect(err?.message).toMatch(/ Or select_device another one\.$/);
      expect(err?.message).not.toContain('no longer booted');

      await registry.select('android', 'emulator-5556');
      devices[1] = device('emulator-5556', 'offline');
      await expect(registry.get('android', {})).rejects.toThrow(/^Selected android device "emulator-5556" is offline: /);
    });

    it('a select() landing during an unbound probe that saw only an unauthorized phone wins over the refusal', async () => {
      // The user accepts the prompt and selects the phone while get() waits on
      // a listing taken before: get() must honour the binding, not throw.
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      let first = true;
      const bound: string[] = [];
      const registry = new AdapterRegistry({
        factory: (_p, id) => { bound.push(id); return new FakeAdapter({}, 'none'); },
        discovery: discoveryOver(async () => {
          if (!first) return [device('R58M123')];
          first = false;
          const stale = [device('R58M123', 'unauthorized')];
          await gate;
          return stale;
        }),
      });
      const racing = registry.get('android', {});
      await registry.select('android', 'R58M123');
      release();
      await expect(racing).resolves.toBeInstanceOf(FakeAdapter);
      expect(bound).toEqual(['R58M123']);
    });

    it('a pinned device listed twice (a shared serial) stays usable while one entry is booted', async () => {
      const { registry, devices } = makeRegistry([device('0123456789ABCDEF')]);
      await registry.select('android', '0123456789ABCDEF');
      devices.unshift(device('0123456789ABCDEF', 'unauthorized'));
      await expect(registry.get('android', {})).resolves.toBeInstanceOf(FakeAdapter);
    });

    it('iOS keeps its wording on the pinned path: a shut-down simulator is "no longer booted"', async () => {
      const { registry, devices } = makeRegistry([device('sim', 'booted', 'ios')]);
      await registry.select('ios', 'sim');
      devices[0] = device('sim', 'offline', 'ios');
      await expect(registry.get('ios', {})).rejects.toThrow(
        'Selected ios device "sim" is no longer booted — reboot it or select_device another one',
      );
    });

    it('iOS keeps its wording: a shut-down simulator is "boot it first"', async () => {
      const { registry } = makeRegistry([device('sim', 'offline', 'ios')]);
      await expect(registry.select('ios', 'sim')).rejects.toThrow('Device "sim" is offline — boot it first');
    });
  });

  // D22: a `simctl list devices` still-booted check would cost ~110 ms on every iOS tool call. Discovery's check owns
  // the proof and its steps (pinned in adapters/discovery.test.ts); here, what the registry does with it.
  describe('the bound simulator proven booted from its device.plist (D22)', () => {
    it('proven booted: no listing, the same cached adapter, bound to the same simulator', async () => {
      const { registry, probes, bound, plistReads } = makeRegistry([device('sim', 'booted', 'ios')], undefined, async () => true);
      const adapter = await registry.get('ios', {}); // unbound: the auto-pick lists, and asks no proof
      expect(plistReads).toEqual([]);
      expect(await registry.get('ios', {})).toBe(adapter);
      expect(plistReads).toEqual(['sim']);
      expect(probes).toEqual(['ios']); // the bound call listed nothing
      expect(bound).toEqual(['sim+auto']);
    });

    it('a PINNED simulator proven booted lists only for select_device, not for each call', async () => {
      const { registry, probes, plistReads } = makeRegistry([device('a', 'booted', 'ios'), device('b', 'booted', 'ios')], undefined, async () => true);
      await registry.select('ios', 'b');
      await registry.get('ios', {});
      await registry.get('ios', { treeSource: 'wda' });
      expect(probes).toEqual(['ios']);
      expect(plistReads).toEqual(['b', 'b']);
    });

    it('a proof that rejects: the bound call lists, and a shut-down pin keeps its wording', async () => {
      const { registry, devices, probes } = makeRegistry([device('sim', 'booted', 'ios')], undefined, async () => Promise.reject(new Error('EACCES')));
      await registry.select('ios', 'sim');
      devices[0] = device('sim', 'offline', 'ios');
      await expect(registry.get('ios', {})).rejects.toThrow(
        'Selected ios device "sim" is no longer booted — reboot it or select_device another one',
      );
      expect(probes).toEqual(['ios', 'ios']); // select's listing, then the check's
    });

    it('the server\'s registry is built on the real factory and discovery', () => {
      expect(defaultRegistryDeps).toEqual({ factory: defaultFactory, discovery: defaultDiscovery });
    });

    it('a select() landing while the proof is read wins: get() starts over against the new binding', async () => {
      let gate: Promise<void> | undefined;
      const { registry, bound, created } = makeRegistry(
        [device('a', 'booted', 'ios'), device('b', 'booted', 'ios')],
        undefined,
        async () => (await gate, true),
      );
      const first = (await registry.get('ios', {})) as FakeAdapter; // auto-binds a
      let release!: () => void;
      gate = new Promise((r) => { release = r; });
      const racing = registry.get('ios', {}); // bound to a, frozen on a's proof
      await Promise.resolve();
      gate = undefined;
      await registry.select('ios', 'b'); // evicts a, binds b
      release();
      const adapter = await racing;
      expect(bound).toEqual(['a+auto', 'b+auto']);
      expect(adapter).toBe(created[1]);
      expect(adapter).not.toBe(first);
      expect(registry.boundId('ios')).toBe('b');
    });
  });

  it('a vanished PINNED device is an error, not a silent fallback', async () => {
    const { registry, devices } = makeRegistry([device('phone'), device('emulator')]);
    await registry.select('android', 'phone');
    devices.splice(0, 1); // phone disconnects
    await expect(registry.get('android', {})).rejects.toThrow(/no longer booted/);
  });

  it('a vanished auto-picked device falls back to the next booted one', async () => {
    const { registry, bound, devices } = makeRegistry([device('first'), device('second')]);
    await registry.get('android', {});
    devices.splice(0, 1); // first disconnects
    await registry.get('android', {});
    expect(bound).toEqual(['first', 'second']);
  });

  it('caches per tree-source setting: same setting shares an instance, wda and idb get their own', async () => {
    const { registry, bound } = makeRegistry([device('sim', 'booted', 'ios')]);
    // `{}` is a project that configures no setting: the default's instance.
    const dflt = await registry.get('ios', {});
    const wda = await registry.get('ios', { treeSource: 'wda' });
    expect(await registry.get('ios', { treeSource: 'wda' })).toBe(wda);
    expect(wda).not.toBe(dflt);
    // an explicit auto IS the default (A41a) — no third instance; an explicit idb is one
    expect(await registry.get('ios', { treeSource: 'auto' })).toBe(dflt);
    const idb = await registry.get('ios', { treeSource: 'idb' });
    expect(idb).not.toBe(dflt);
    expect(bound).toEqual(['sim+auto', 'sim+wda', 'sim+idb']);
  });

  it('android has no tree source — a stray kind neither forks the cache nor reaches the factory', async () => {
    const { registry, bound } = makeRegistry([device('phone')]);
    const plain = await registry.get('android', {});
    expect(await registry.get('android', { treeSource: 'wda' })).toBe(plain);
    expect(bound).toEqual(['phone']);
  });

  it('select() pins ALL tree-source kinds of the platform to the device', async () => {
    const { registry, bound } = makeRegistry([
      device('a', 'booted', 'ios'),
      device('b', 'booted', 'ios'),
    ]);
    await registry.select('ios', 'b');
    await registry.get('ios', {});
    await registry.get('ios', { treeSource: 'wda' });
    expect(bound).toEqual(['b+auto', 'b+wda']);
  });

  it('select() of the device already bound drops only an adapter that fell back (fallback, A41a): the next get builds a fresh one', async () => {
    const { registry, created } = makeRegistry([device('sim', 'booted', 'ios')]);
    await registry.select('ios', 'sim');
    const fallen = Object.assign((await registry.get('ios', {})) as FakeAdapter, { fallback: { note: 'read through idb' } });
    const wda = (await registry.get('ios', { treeSource: 'wda' })) as FakeAdapter;
    await registry.select('ios', 'sim');
    expect(fallen.disposed).toBe(1);
    expect(wda.disposed).toBe(0);
    expect(await registry.get('ios', { treeSource: 'wda' })).toBe(wda);
    const fresh = await registry.get('ios', {});
    expect(fresh).not.toBe(fallen);
    expect(created).toHaveLength(3);
    // A healthy adapter survives a re-select of its device.
    await registry.select('ios', 'sim');
    expect(await registry.get('ios', {})).toBe(fresh);
  });

  it('select() to a DIFFERENT device disposes the old device\'s cached adapters', async () => {
    const { registry, created } = makeRegistry([
      device('a', 'booted', 'ios'),
      device('b', 'booted', 'ios'),
    ]);
    const oldDefault = (await registry.get('ios', {})) as FakeAdapter;
    const oldWda = (await registry.get('ios', { treeSource: 'wda' })) as FakeAdapter;
    await registry.select('ios', 'b');
    expect(oldDefault.disposed).toBe(1);
    expect(oldWda.disposed).toBe(1);
    // the new device gets fresh instances, disposed ones never resurface
    expect(await registry.get('ios', { treeSource: 'wda' })).not.toBe(oldWda);
    expect(created.filter((a) => a.disposed > 0)).toHaveLength(2);
  });

  it('re-selecting the SAME device keeps its adapters undisposed', async () => {
    const { registry } = makeRegistry([device('a', 'booted', 'ios')]);
    const adapter = (await registry.get('ios', { treeSource: 'wda' })) as FakeAdapter;
    await registry.select('ios', 'a');
    expect(adapter.disposed).toBe(0);
    expect(await registry.get('ios', { treeSource: 'wda' })).toBe(adapter);
  });

  it('get() racing select() re-reads the binding — never resurrects the evicted adapter', async () => {
    // get() captures the binding, then awaits a probe; select() runs to
    // completion during that await (evicts device a, rebinds to b). Without
    // the post-await re-read, get() resumes against the STALE binding and
    // re-caches a fresh adapter for the deselected device — a zombie that is
    // never disposed and shadows the user's explicit selection.
    let gate: Promise<void> | undefined;
    const { registry, bound, created } = makeRegistry(
      [device('a', 'booted', 'ios'), device('b', 'booted', 'ios')],
      () => gate,
    );
    const first = (await registry.get('ios', {})) as FakeAdapter; // auto-binds a
    expect(bound).toEqual(['a+auto']);

    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    const racing = registry.get('ios', {}); // captures binding a, freezes on the probe
    gate = undefined; // select()'s own probe must run through
    await registry.select('ios', 'b'); // evicts + disposes a's adapter, binds b
    expect(first.disposed).toBe(1);

    release();
    const resumed = (await racing) as FakeAdapter;
    expect(resumed).not.toBe(first);
    expect(bound).toEqual(['a+auto', 'b+auto']); // no second adapter for the deselected a
    expect(resumed).toBe(await registry.get('ios', {})); // and it IS b's cached adapter
    expect(created.filter((a) => a.disposed > 0)).toEqual([first]);
  });

  it('evicting a vanished auto-picked device disposes its adapters', async () => {
    const { registry, devices } = makeRegistry([
      device('first', 'booted', 'ios'),
      device('second', 'booted', 'ios'),
    ]);
    const orphan = (await registry.get('ios', { treeSource: 'wda' })) as FakeAdapter;
    devices.splice(0, 1); // first disconnects
    const next = await registry.get('ios', { treeSource: 'wda' });
    expect(orphan.disposed).toBe(1);
    expect(next).not.toBe(orphan);
  });
});

describe('AdapterRegistry.shutdown — the process-shutdown path', () => {
  it('disposes every cached adapter, drops bindings, and WAITS for async disposals', async () => {
    const { registry, created } = makeRegistry([device('phone'), device('sim', 'booted', 'ios')]);
    await registry.get('android', {});
    await registry.get('ios', { treeSource: 'wda' });
    expect(created).toHaveLength(2);
    // An async dispose (the iOS wda variant shuts its WdaServer down) must be
    // awaited, or process.exit would race the kill and orphan the WDA.
    let stopped = false;
    created[1].onDispose = () =>
      new Promise<void>((resolve) => setTimeout(() => { stopped = true; resolve(); }, 20));
    await registry.shutdown();
    expect(created[0].disposed).toBe(1);
    expect(created[1].disposed).toBe(1);
    expect(stopped).toBe(true);
    expect(registry.boundId('android')).toBeUndefined();
    expect(registry.boundId('ios')).toBeUndefined();
  });

  it('tolerates a dispose that throws or rejects — the other adapters are still disposed', async () => {
    const { registry, created } = makeRegistry([device('a'), device('b', 'booted', 'ios')]);
    await registry.get('android', {});
    await registry.get('ios', {});
    created[0].dispose = () => { throw new Error('boom'); };
    created[1].onDispose = () => Promise.reject(new Error('later boom'));
    await expect(registry.shutdown()).resolves.toBeUndefined();
    expect(created[1].disposed).toBe(1);
  });

  it('waits for an eviction still disposing — a shutdown just after a switch must not cut its teardown short', async () => {
    // select() evicts the previous device's adapters without waiting for
    // their disposals (an iOS/wda one stops its WebDriverAgent and polls the
    // port); a shutdown that came right after must still wait for them.
    const { registry, created } = makeRegistry([device('a', 'booted', 'ios'), device('b', 'booted', 'ios')]);
    await registry.select('ios', 'a');
    await registry.get('ios', { treeSource: 'wda' });
    let release!: () => void;
    created[0].onDispose = () => new Promise<void>((r) => { release = r; });
    await registry.select('ios', 'b'); // evicts a: its dispose is still running
    expect(created[0].disposed).toBe(1);
    let done = false;
    const closing = registry.shutdown().then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    release();
    await closing;
    expect(done).toBe(true);
    // Deliberate private reach: an ended disposal leaves the set, or every
    // switch in a long session would keep one promise forever.
    expect((registry as unknown as { evictions: Set<Promise<void>> }).evictions.size).toBe(0);
  });

  it('a get() parked on a probe when shutdown ran cannot cache a fresh adapter afterwards', async () => {
    // Otherwise the in-flight tool call would create — and on iOS/wda spawn —
    // exactly the server the shutdown just stopped, into a registry nobody
    // disposes again.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let gated = true;
    const { registry, created } = makeRegistry([device('sim', 'booted', 'ios')], async () => { if (gated) await gate; });
    const inflight = registry.get('ios', { treeSource: 'wda' });
    await new Promise((r) => setTimeout(r, 5)); // let it park on the probe
    gated = false;
    await registry.shutdown();
    release();
    await expect(inflight).rejects.toThrow(/shutting down/);
    expect(created.filter((a) => a.disposed === 0)).toHaveLength(0);
    await expect(registry.get('ios', {})).rejects.toThrow(/shutting down/);
    await expect(registry.select('ios', 'sim')).rejects.toThrow(/shutting down/);
  });
});

describe('defaultFactory — the wiring the injected factories above never see', () => {
  // No device is touched. Which backend a kind gets is adapters/ knowledge and
  // is pinned there (ios-tree-source.test.ts, createIosTreeSource); this file
  // pins only what the registry adds: the bound device id goes through and
  // android gets its own adapter. (There is no unbound call: the id is
  // required by the type, and listing is DeviceDiscovery's.)

  it('a bound wda adapter is bound to the GIVEN device id — its WebDriverAgent holds that udid\'s port, not `booted`\'s', () => {
    // The one consequence of the udid a wda source is constructed with that
    // is visible without a device: WdaServer allocates its port per UDID at
    // construction (wdaPortFor). After a reset, the FIRST udid asked for gets
    // 8100 — so if construction asked for ours, ours already holds it.
    resetWdaPortAllocatorForTests();
    defaultFactory('ios', 'AAAA-1111', { treeSource: 'wda' });
    expect(wdaPortFor('AAAA-1111')).toBe(8100);
    expect(wdaPortFor('booted')).toBe(8101);
  });

  it("'idb' builds NO WebDriverAgent: no port is allocated for the device", () => {
    // The inverse of the pin above, and the one that catches a factory that
    // ignores the kind: with no wda source constructed, nothing has asked the
    // allocator for this udid, so the first asker after the reset still gets
    // 8100 — here, this test.
    resetWdaPortAllocatorForTests();
    defaultFactory('ios', 'AAAA-1111', { treeSource: 'idb' });
    expect(wdaPortFor('X')).toBe(8100);
  });

  it('an android adapter reads its trees through a reader of its own device (ADR 0050), no process started yet', () => {
    const readers = ['S1', 'S2'].map((serial) => (defaultFactory('android', serial) as unknown as { reader?: { serial: string } }).reader);
    expect(readers.map((r) => [r instanceof AndroidReader, r?.serial])).toEqual([[true, 'S1'], [true, 'S2']]);
  });

  it('an omitted setting is auto (A41a): it holds a WebDriverAgent source, so the port is allocated — no process yet', () => {
    resetWdaPortAllocatorForTests();
    defaultFactory('ios', 'BBBB-2222');
    expect(wdaPortFor('BBBB-2222')).toBe(8100);
    expect(wdaPortFor('X')).toBe(8101);
  });

  it("'wda' DOES allocate the device's port — the kind, not the call, decides", () => {
    resetWdaPortAllocatorForTests();
    defaultFactory('ios', 'AAAA-1111', { treeSource: 'wda' });
    expect(wdaPortFor('X')).toBe(8101);
  });

  it('a bound ios adapter reads with the kind it was built with — an omitted kind as idb', () => {
    // Construction only: a wda source allocates a port and nothing else
    // (the pins above rely on the same), so no WebDriverAgent, xcodebuild or
    // idb is started here.
    resetWdaPortAllocatorForTests();
    // Nothing above the adapter dispatches on the kind; the one thing it changes the adapter says is its keyboard
    // advice (ios.ts#keyboardAdvice), so the wiring is read off that.
    const kindOf = (adapter: DeviceAdapter) => ((adapter as IosAdapter).keyboardAdvice.includes('with treeSource: idb no guard acts') ? 'idb' : 'wda');
    expect(kindOf(defaultFactory('ios', 'AAAA-1111'))).toBe('idb');
    expect(kindOf(defaultFactory('ios', 'AAAA-1111', { treeSource: 'idb' }))).toBe('idb');
    expect(kindOf(defaultFactory('ios', 'AAAA-1111', { treeSource: 'wda' }))).toBe('wda');
  });

  it('android gets an AndroidAdapter, whatever the kind says; ios an IosAdapter', () => {
    expect(defaultFactory('android', 'emulator-5554')).toBeInstanceOf(AndroidAdapter);
    expect(defaultFactory('android', 'emulator-5554', { treeSource: 'wda' })).toBeInstanceOf(AndroidAdapter);
    resetWdaPortAllocatorForTests();
    expect(defaultFactory('ios', 'AAAA-1111')).toBeInstanceOf(IosAdapter);
  });
});
