import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';

// The one test of the run tests/fixtures/temp-root/vitest.config.ts makes for tests/setup/temp-root.test.ts. It writes
// the run's root's name to `AVERI_FIXTURE_ROOT` (a file outside it), makes a temporary folder and removes it, unless
// `AVERI_FIXTURE_LEAK` is 1. When `AVERI_FIXTURE_HANG` is 1 it first marks the root (`started`) and waits to be stopped.

it('makes a temporary folder', async () => {
  if (process.env.AVERI_FIXTURE_ROOT !== undefined) writeFileSync(process.env.AVERI_FIXTURE_ROOT, basename(tmpdir()));
  if (process.env.AVERI_FIXTURE_HANG === '1') {
    writeFileSync(join(tmpdir(), 'started'), '');
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
  const dir = mkdtempSync(join(tmpdir(), 'averi-fixture-leak-'));
  expect(dir.startsWith(tmpdir())).toBe(true);
  if (process.env.AVERI_FIXTURE_LEAK !== '1') rmSync(dir, { recursive: true, force: true });
}, 60_000);
