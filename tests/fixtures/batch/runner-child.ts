import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configOf } from '../../../scripts/truth/batch/runner-lines.js';
import { runBatch } from '../../../scripts/truth/batch/runner.js';

// Run as a child process: argv[2] is its folder, argv[3] its scenario (`int` waits to be interrupted, `quick` ends by
// itself, `noexit` is `quick` with a failing block and no process.exit).

const [dir, scenario] = process.argv.slice(2);
const HELPER = join(import.meta.dirname, 'proc-child.mjs');
const node = process.execPath;
const at = (name: string) => join(dir, name);

const repo = at('repo');
mkdirSync(repo);
const git = (...args: string[]) => execFileSync('git', args, { timeout: 10_000, stdio: 'ignore' });
git('-c', 'init.defaultBranch=main', 'init', '-q', repo);
git('-C', repo, '-c', 'user.name=batch-test', '-c', 'user.email=batch-test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');

const result = await runBatch({
  name: 'batch-r',
  needs: {},
  blocks: [
    { id: 'kf', label: 'kf live verdict', needs: [], run: async (ctx) => (scenario === 'noexit' ? ctx.verdict('FAIL', 'a fixture') : ctx.verdict('PASS', 'a fixture')) },
    {
      id: 'E5',
      label: 'E5 verdict',
      needs: [],
      run: async (ctx) => {
        ctx.open('E5', {
          hand: ['E5: node e5.ts --restore'],
          cleanup: 'E5 cleanup',
          restore: async (run) => {
            const r = await run(node, [HELPER, 'slow', at('E5.started'), at('E5.done'), '0'], { secs: 10 });
            return r.code === 0 && existsSync(at('E5.done')) ? { ok: true, how: 'its state read back' } : { ok: false, why: `its restore exit ${r.code}` };
          },
        });
        const probe = scenario !== 'int' ? ctx.bounded(node, [HELPER, 'echo', 'probe done'], { secs: 10 }) : ctx.bounded(node, [HELPER, 'tree', at('probe.pids')], { secs: 30 });
        writeFileSync(at('ready'), String(process.pid));
        await probe;
        ctx.close('E5');
        ctx.verdict('PASS', 'the probe ended');
      },
    },
  ],
  config: configOf(['--out', at('out'), '--repo', repo], {}),
});
// runBatch leaves the exit to its caller (A21): at once, as a batch's CLI entry does — unless `noexit`, a batch that
// forgets it: its run's code is the process's still (the real seam's exitCode, runBatch's backstop).
if (scenario !== 'noexit') process.exit(result.exit);
