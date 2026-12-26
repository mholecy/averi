import type { DeviceDiscovery } from '../../src/adapters/discovery.js';
import type { Device, Platform } from '../../src/adapters/types.js';

export const device = (id: string, state: Device['state'] = 'booted', platform: Platform = 'android'): Device => ({
  id,
  platform,
  name: id,
  osVersion: '14',
  state,
});

export function recordingListing(devices: Device[], onList?: () => Promise<void> | void) {
  const platforms: Platform[] = [];
  const versions: boolean[] = [];
  const listing: DeviceDiscovery['list'] = async (platform, opts) => {
    platforms.push(platform);
    versions.push(opts?.versions ?? true);
    await onList?.();
    return devices.filter((d) => d.platform === platform);
  };
  return { listing, platforms, versions };
}
