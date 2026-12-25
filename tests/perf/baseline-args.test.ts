import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// baseline.ts's arguments, asked of the script itself: every refusal below comes before it asks a device anything, and
// the one of an unknown scenario names the tree source the run would have had.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
function refusal(...argv: string[]): string {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/perf/baseline.ts', '--device', 'none', ...argv], { cwd: ROOT, encoding: 'utf8' });
  expect(r.status).toBe(1);
  return /^Error: (.*)$/m.exec(r.stderr)?.[1] ?? r.stderr;
}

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
