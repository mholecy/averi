import type { AdapterFactory } from '../../src/mcp/registry.js';
import { liveIosLine, type LiveIosDeps, type Side } from '../differential/side.js';
import { hookSwipes, type SwipeHook } from './live-carousel.js';

export function liveFactory(side: Pick<Side, 'root' | 'defaultFactory' | 'liveIos'>, opts: { wda: LiveIosDeps; swipeHook: SwipeHook }): AdapterFactory {
  return (platform, deviceId, adapterOpts) => {
    if (platform === 'android') return hookSwipes(side.defaultFactory(platform, deviceId, adapterOpts), opts.swipeHook);
    if (side.liveIos === undefined) throw new Error(`side ${side.root}: ${liveIosLine(undefined)} — the live golden cannot build its iOS adapter`);
    return side.liveIos.adapter(deviceId, adapterOpts?.treeSource ?? 'idb', opts.wda);
  };
}
