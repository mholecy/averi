import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const CONFIG = fileURLToPath(new URL('../../../fixtures/apps/rn/metro.config.js', import.meta.url));

interface MetroConfig {
  resolver: { useWatchman?: boolean };
}

/** The app's node_modules are absent in a clean checkout. */
const metroConfigStub = {
  getDefaultConfig: (): MetroConfig => ({ resolver: { useWatchman: true } }),
  mergeConfig: (base: MetroConfig, over: MetroConfig): MetroConfig => ({
    ...base,
    ...over,
    resolver: { ...base.resolver, ...over.resolver },
  }),
};

function loadMetroConfig(): MetroConfig {
  const real = createRequire(CONFIG);
  const requireStubbed = (id: string): unknown => (id === '@react-native/metro-config' ? metroConfigStub : real(id));
  const module = { exports: {} as MetroConfig };
  new Function('module', 'require', '__dirname', readFileSync(CONFIG, 'utf8'))(module, requireStubbed, dirname(CONFIG));
  return module.exports;
}

it('the React Native lab app bundles without Watchman', () => {
  expect(loadMetroConfig().resolver.useWatchman).toBe(false);
});
