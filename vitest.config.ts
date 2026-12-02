import { configDefaults, defineConfig } from 'vitest/config';

/**
 * `npx vitest run`: vitest's defaults, less reports/, where a killed mutation run's sandbox leaves copies of the tests
 * (ADR 0038, A37), and less .claude/, where an agent's worktree holds a whole checkout of its own. The run's temporary
 * folder is a root of its own, removed at the end, and an entry a test left in it fails the run
 * (tests/setup/temp-root.ts, A131). The mutation run's own config is vitest.mutation.config.ts.
 */
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'reports/**', '.claude/**'],
    globalSetup: ['tests/setup/suite.global.ts'],
  },
});
