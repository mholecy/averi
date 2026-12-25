import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { uncleanWarning } from '../../scripts/perf/session.js';

// baseline.ts's arguments, asked of the script itself: every refusal below comes before it asks a device anything, and
// the one of an unknown scenario names the tree source the run would have had.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
function refusal(...argv: string[]): string {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/perf/baseline.ts', '--device', 'none', ...argv], { cwd: ROOT, encoding: 'utf8' });
  expect(r.status).toBe(1);
  return /^Error: (.*)$/m.exec(r.stderr)?.[1] ?? r.stderr;
}

describe('uncleanWarning — said before a run whose JSON compare.ts would refuse', () => {
  const commit = { head: 'a', subject: 's', dirty: false };
  it('warns of a modified tracked file, and of no commit at all, never of a clean one', () => {
    expect(uncleanWarning(commit)).toBeUndefined();
    expect(uncleanWarning({ ...commit, dirty: true })).toBe('warning: a tracked file is modified, so scripts/perf/compare.ts will refuse this run: commit first to compare it');
    expect(uncleanWarning(undefined)).toBe('warning: no git commit is read here, so scripts/perf/compare.ts will refuse this run: commit first to compare it');
  });
});

describe('baseline.ts --tree-source', () => {
  it.each(['native', 'react-native'])('is the product\'s default, auto, for the %s app', (app) => {
    expect(refusal('--platform', 'ios', '--app', app, '--scenarios', 'none')).toContain(`no ${app} scenario none on ios through auto: `);
  });
  it.each(['auto', 'idb', 'wda'])('takes %s', (source) => {
    expect(refusal('--platform', 'ios', '--tree-source', source, '--scenarios', 'none')).toContain(`on ios through ${source}: `);
  });
  it('refuses any other, naming the three', () => {
    expect(refusal('--platform', 'ios', '--tree-source', 'xcui')).toBe('--tree-source xcui: auto, idb, wda');
  });
});
