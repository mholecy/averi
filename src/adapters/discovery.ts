import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { exec as defaultExec, type ExecFn } from './exec.js';
import { adbShellArgv } from './adb-shell.js';
import { simctl } from './xcode-env.js';
import type { Device, Platform } from './types.js';

interface AdbStateRow {
  state: Device['state'];
  unusable?: string;
}

const ADB_STATES: Readonly<Record<'device' | 'offline' | 'unauthorized', AdbStateRow>> = {
  device: { state: 'booted' },
  offline: {
    state: 'offline',
    unusable:
      'is offline: adb sees it but cannot talk to it. An emulator still booting reads offline for a while — ' +
      'wait until `adb devices` reads `device`; if it stays offline, `adb kill-server && adb start-server`, then ' +
      'restart the emulator or reconnect the USB cable.',
  },
  unauthorized: {
    state: 'unauthorized',
    unusable:
      'is unauthorized: adb sees it, but the device has not accepted this computer\'s debugging key. On a ' +
      'phone, unlock it and accept the "Allow USB debugging?" prompt; on an emulator, `adb kill-server`, then ' +
      '`adb devices` to reconnect (restart the emulator if it stays unauthorized).',
  },
};

type AdbState = keyof typeof ADB_STATES;

const ADB_LINE = new RegExp(`^(\\S+)\\s+(${Object.keys(ADB_STATES).join('|')})\\b`);

/**
 * `versions: false` saves an `adb shell` round trip per Android device: the bound device is checked on every tool call.
 */
export interface ListOpts {
  versions?: boolean;
}

export async function listAndroidDevices(exec: ExecFn = defaultExec, opts: ListOpts = {}): Promise<Device[]> {
  const versions = opts.versions ?? true;
  const { stdout } = await exec('adb', ['devices', '-l']);
  const listed: Promise<Device>[] = [];
  for (const line of stdout.toString('utf8').split('\n').slice(1)) {
    const match = line.trim().match(ADB_LINE);
    if (!match) continue;
    const [, id, adbState] = match;
    const state = adbState as AdbState;
    const model = line.match(/model:(\S+)/)?.[1] ?? id;
    const osVersion = versions && state === 'device' ? androidVersion(exec, id) : Promise.resolve('unknown');
    listed.push(osVersion.then((v) => ({ id, platform: 'android', name: model, osVersion: v, state: ADB_STATES[state].state })));
  }
  return Promise.all(listed);
}

/** The version is only displayed, so a stuck transport must not hold the listing for exec's 30 s. */
const GETPROP_TIMEOUT_MS = 5_000;

/** Never throws: a device whose getprop fails is still listed. */
async function androidVersion(exec: ExecFn, id: string): Promise<string> {
  try {
    const prop = await exec('adb', adbShellArgv(id, ['getprop', 'ro.build.version.release']), { timeoutMs: GETPROP_TIMEOUT_MS });
    return prop.stdout.toString('utf8').trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function androidUnusable(device: Device): string | undefined {
  if (device.platform !== 'android') return undefined;
  return Object.values(ADB_STATES).find((s) => s.state === device.state)?.unusable;
}

export async function listIosDevices(exec: ExecFn = defaultExec): Promise<Device[]> {
  const { stdout } = await simctl(exec, ['list', 'devices', '--json']);
  const parsed = JSON.parse(stdout.toString('utf8')) as {
    devices: Record<string, { udid: string; name: string; state: string; isAvailable: boolean }[]>;
  };
  const devices: Device[] = [];
  for (const [runtime, list] of Object.entries(parsed.devices)) {
    if (!runtime.includes('SimRuntime.iOS-')) continue;
    const osVersion = runtime.match(/iOS-(\d+(?:-\d+)*)/)?.[1]?.replace(/-/g, '.') ?? 'unknown';
    for (const d of list) {
      if (!d.isAvailable) continue;
      devices.push({
        id: d.udid,
        platform: 'ios',
        name: d.name,
        osVersion,
        state: d.state === 'Booted' ? 'booted' : 'offline',
      });
    }
  }
  return devices;
}

export type ReadText = (path: string) => Promise<string>;

const readText: ReadText = (path) => readFile(path, 'utf8');

/** CoreSimulator's private numbering, simctl's `Booted`. */
const DEVICE_PLIST_BOOTED_STATE = '3';

/**
 * `false` means "cannot tell from the file", not "shut down". The format is private to CoreSimulator, so anything but
 * the exact shape measured is not believed, and the caller asks simctl.
 * docs/adr/0031-the-bound-simulator-is-proven-booted-from-its-own-record.md
 */
export async function iosBootedFromDevicePlist(udid: string, read: ReadText = readText, home: string = homedir()): Promise<boolean> {
  let text: string;
  try {
    text = await read(join(home, 'Library', 'Developer', 'CoreSimulator', 'Devices', udid, 'device.plist'));
  } catch {
    return false;
  }
  const one = (pattern: RegExp): string | undefined => {
    const all = [...text.matchAll(pattern)];
    return all.length === 1 ? all[0][1] : undefined;
  };
  return (
    (text.match(/<dict\b/g) ?? []).length === 1 &&
    one(/<key>UDID<\/key>\s*<string>([^<]*)<\/string>/g) === udid &&
    one(/<key>state<\/key>\s*<integer>([^<]*)<\/integer>/g) === DEVICE_PLIST_BOOTED_STATE &&
    !/<key>isDeleted<\/key>\s*<true\s*\/>/.test(text)
  );
}

export type BoundCheck = { usable: true } | { usable: false; listed: Device | undefined };

export interface DeviceDiscovery {
  list(platform: Platform, opts?: ListOpts): Promise<Device[]>;
  check(platform: Platform, deviceId: string): Promise<BoundCheck>;
}

export type BootedProof = (udid: string) => Promise<boolean>;

/** Every entry with the id counts: cheap phones can share a serial. */
export function discoveryOver(listing: DeviceDiscovery['list'], iosBooted?: BootedProof): DeviceDiscovery {
  const proven = async (udid: string): Promise<boolean> => {
    if (iosBooted === undefined) return false;
    try {
      return await iosBooted(udid); // awaited here, so the catch sees a rejection too
    } catch {
      return false;
    }
  };
  return {
    list: listing,
    async check(platform, deviceId) {
      if (platform === 'ios' && (await proven(deviceId))) return { usable: true };
      const matches = (await listing(platform, { versions: false })).filter((d) => d.id === deviceId);
      return matches.some((d) => d.state === 'booted') ? { usable: true } : { usable: false, listed: matches[0] };
    },
  };
}

export function discoveryWith(exec: ExecFn, iosBooted?: BootedProof): DeviceDiscovery {
  return discoveryOver((platform, opts) => (platform === 'android' ? listAndroidDevices(exec, opts) : listIosDevices(exec)), iosBooted);
}

export const defaultDiscoveryDeps = { exec: defaultExec, iosBooted: iosBootedFromDevicePlist } as const;

export const defaultDiscovery: DeviceDiscovery = discoveryWith(defaultDiscoveryDeps.exec, defaultDiscoveryDeps.iosBooted);
