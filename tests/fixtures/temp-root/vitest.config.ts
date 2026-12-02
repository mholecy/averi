import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * A run of one test file under the suite's own globalSetup (tests/setup/suite.global.ts), which
 * tests/setup/temp-root.test.ts spawns to read the run's exit code and output. Vite's cache goes where the spawning
 * test says (`AVERI_FIXTURE_CACHE`, a folder it removes), not into the repository's node_modules.
 */
export default defineConfig({
  cacheDir: process.env.AVERI_FIXTURE_CACHE,
  test: {
    include: ['leak.fixture.ts'],
    globalSetup: [fileURLToPath(new URL('../../setup/suite.global.ts', import.meta.url))],
  },
});
