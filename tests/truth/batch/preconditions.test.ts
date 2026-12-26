import { describe, expect, it } from 'vitest';
import { GIT_SECS, NOT_STARTED, TIMED_OUT, type Call, type CallResult, type Run } from '../../../scripts/truth/batch/bounded.js';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { checkout, gitEnv, preconditionLine, SHOWN_PATHS } from '../../../scripts/truth/batch/preconditions.js';
import { exitCodeOf, parseVerdictLine, type Summary } from '../../../scripts/truth/batch/words.js';

const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const ok = (out = ''): CallResult => ({ code: 0, timedOut: false, signal: null, out, err: '' });
const exit = (code: number, err = ''): CallResult => ({ code, timedOut: false, signal: null, out: '', err });
const timedOut: CallResult = { code: TIMED_OUT, timedOut: true, signal: 'SIGKILL', out: '', err: '' };

const TOP = 'rev-parse --show-toplevel';
function fakeGit(rules: readonly [string, CallResult][]) {
  const calls: { cmd: string; args: readonly string[]; call: Call | undefined }[] = [];
  const run: Run = async (cmd, args, call) => {
    calls.push({ cmd, args, call });
    const said = args.join(' ');
    const rule = rules.find(([words]) => said.includes(words));
    if (rule === undefined && said.includes(TOP)) return ok(`${nodeFs.real(args[1])}\n`);
    if (rule === undefined) throw new Error(`no answer for git ${said}`);
    return rule[1];
  };
  const said = () => calls.map((c) => c.args.slice(2).join(' '));
  return { run, calls, said };
}

const clean: [string, CallResult][] = [
  ['rev-parse --verify HEAD^{commit}', ok(`${HEAD}\n`)],
  ['rev-parse --verify refs/heads/main^{commit}', ok(`${HEAD}\n`)],
  ['status', ok('')],
];

describe('checkout — main\'s HEAD, no modified tracked file', () => {
  it('HEAD = main, clean: ok, with the HEAD commit; every call git -C <repo>, in order, through the Run given', async () => {
    const g = fakeGit(clean);
    expect(await checkout({ repo: 'the/repo', run: g.run })).toEqual({ ok: true, head: HEAD });
    expect(g.calls.every((c) => c.cmd === 'git' && c.args[0] === '-C' && c.args[1] === 'the/repo')).toBe(true);
    expect(g.said()).toEqual([TOP, 'rev-parse --verify HEAD^{commit}', 'rev-parse --verify refs/heads/main^{commit}', '--no-optional-locks status --porcelain -z --untracked-files=no']);
  });

  it('HEAD ≠ main: both named by their short shas, and what to do ("git switch main, then rerun")', async () => {
    const g = fakeGit([['refs/heads/main', ok(`${MAIN}\n`)], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: "the checkout's HEAD (aaaaaaaa) is not main's (bbbbbbbb) — git switch main, then rerun" });
  });

  it('modified tracked files: their count and the first few paths named; a rename counted once, by its new path (status -z)', async () => {
    const g = fakeGit([['status', ok(' M a.ts\0M  b.ts\0R  new.ts\0old.ts\0')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'the checkout has 3 modified tracked file(s) (a.ts, b.ts, new.ts) — the batch runs main as committed' });
  });

  it('a modified path holding an R or a C (README, CHANGELOG) is no rename: the entry after it is counted', async () => {
    const g = fakeGit([['status', ok(' M README.md\0 M CHANGELOG.md\0 M x.ts\0')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'the checkout has 3 modified tracked file(s) (README.md, CHANGELOG.md, x.ts) — the batch runs main as committed' });
  });

  it(`more than ${SHOWN_PATHS} modified: the first ${SHOWN_PATHS} named, then how many more; a copy (C) skips its origin too`, async () => {
    const g = fakeGit([['status', ok('C  c2.ts\0c.ts\0 M d.ts\0 D e.ts\0AM f.ts\0 M g.ts\0')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'the checkout has 5 modified tracked file(s) (c2.ts, d.ts, e.ts and 2 more) — the batch runs main as committed' });
    expect(SHOWN_PATHS).toBe(3);
  });

  it('a path holding a line break is named JSON-quoted, and the block\'s line is still one line, never a throw', async () => {
    const g = fakeGit([['status', ok(' M a\nb\0 M c\rd.ts\0')], ...clean]);
    const r = await checkout({ repo: 'r', run: g.run });
    expect(r).toEqual({ ok: false, why: 'the checkout has 2 modified tracked file(s) ("a\\nb", "c\\rd.ts") — the batch runs main as committed' });
    expect(preconditionLine('kf live verdict', r.ok ? '' : r.why)).toBe('kf live verdict: INCONCLUSIVE — precondition: the checkout has 2 modified tracked file(s) ("a\\nb", "c\\rd.ts") — the batch runs main as committed');
  });

  it('a path with a space or a non-ASCII letter is named as it is (status -z quotes nothing)', async () => {
    const g = fakeGit([['status', ok(' M a b/Šť.ts\0')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'the checkout has 1 modified tracked file(s) (a b/Šť.ts) — the batch runs main as committed' });
  });

  it('HEAD ≠ main and modified files: both said, HEAD first (one rerun fixes both)', async () => {
    const g = fakeGit([['refs/heads/main', ok(`${MAIN}\n`)], ['status', ok(' M a.ts\0')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({
      ok: false,
      why: "the checkout's HEAD (aaaaaaaa) is not main's (bbbbbbbb) — git switch main, then rerun; the checkout has 1 modified tracked file(s) (a.ts) — the batch runs main as committed",
    });
  });

  it('no branch main: said so, with git\'s own words; the status still read', async () => {
    const g = fakeGit([['refs/heads/main', exit(128, 'fatal: Needed a single revision\nmore')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'the repo has no branch main (git rev-parse: exit 128: fatal: Needed a single revision)' });
    expect(g.said()).toHaveLength(4);
  });

  it('main unreadable with nothing on stderr: its exit alone; main past its bound: "git timed out", never "no branch main"', async () => {
    expect(await checkout({ repo: 'r', run: fakeGit([['refs/heads/main', exit(128)], ...clean]).run })).toEqual({ ok: false, why: 'the repo has no branch main (git rev-parse: exit 128)' });
    expect(await checkout({ repo: 'r', run: fakeGit([['refs/heads/main', timedOut], ...clean]).run })).toEqual({ ok: false, why: `git timed out (rev-parse main, past its ${GIT_SECS} s bound)` });
  });

  it('no repo there: git failed at the top check, its first line said, and nothing else is asked', async () => {
    const g = fakeGit([[TOP, exit(128, 'fatal: not a git repository (or any of the parent directories): .git\n')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'git rev-parse --show-toplevel failed (exit 128: fatal: not a git repository (or any of the parent directories): .git)' });
    expect(g.said()).toEqual([TOP]);
  });

  it('the repo named is no top of a checkout (a folder inside another one): said with the top git found, nothing else asked', async () => {
    const g = fakeGit([[TOP, ok('/else/where\n')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'r is not the top of a git checkout (top is /else/where)' });
    expect(g.said()).toEqual([TOP]);
    const odd = fakeGit([[TOP, ok('/else/a\nb\n')], ...clean]);
    expect(await checkout({ repo: 'r\nx', run: odd.run })).toEqual({ ok: false, why: '"r\\nx" is not the top of a git checkout (top is /else/a)' });
  });

  it('the top compared through the fs given (BatchFs.real), never the real one behind its back', async () => {
    const fs = { ...nodeFs, real: (p: string) => (p === 'r' ? '/repo/r' : p) };
    expect(await checkout({ repo: 'r', run: fakeGit([[TOP, ok('/repo/r\n')], ...clean]).run, fs })).toEqual({ ok: true, head: HEAD });
    expect(await checkout({ repo: 'r', run: fakeGit([[TOP, ok(`${nodeFs.real('r')}\n`)], ...clean]).run, fs })).toEqual({ ok: false, why: `r is not the top of a git checkout (top is ${nodeFs.real('r')})` });
  });

  it('the top compared by real path: the repo named with a trailing slash is the same top', async () => {
    const g = fakeGit([[TOP, ok(`${nodeFs.real('r')}\n`)], ...clean]);
    expect(await checkout({ repo: 'r/', run: g.run })).toEqual({ ok: true, head: HEAD });
  });

  it('HEAD unreadable (an unborn main): git failed, its first line said, and nothing else is asked', async () => {
    const g = fakeGit([['HEAD^{commit}', exit(128, "fatal: Needed a single revision\n")], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'git rev-parse HEAD failed (exit 128: fatal: Needed a single revision)' });
    expect(g.said()).toEqual([TOP, 'rev-parse --verify HEAD^{commit}']);
  });

  it('a git failure with nothing but blanks on stderr names its exit alone; git\'s line is trimmed (a \\r too)', async () => {
    expect(await checkout({ repo: 'r', run: fakeGit([['status', exit(129)], ...clean]).run })).toEqual({ ok: false, why: 'git status failed (exit 129)' });
    expect(await checkout({ repo: 'r', run: fakeGit([['status', exit(129, '  \r\n')], ...clean]).run })).toEqual({ ok: false, why: 'git status failed (exit 129)' });
    expect(await checkout({ repo: 'r', run: fakeGit([['status', exit(129, ' usage: git status \r\nmore')], ...clean]).run })).toEqual({ ok: false, why: 'git status failed (exit 129: usage: git status)' });
  });

  it('git past its bound: "git timed out", the call and its bound named — the tool\'s own (30 s) or the one given', async () => {
    expect(await checkout({ repo: 'r', run: fakeGit([['HEAD^{commit}', timedOut], ...clean]).run })).toEqual({ ok: false, why: `git timed out (rev-parse HEAD, past its ${GIT_SECS} s bound)` });
    const g = fakeGit([['status', timedOut], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run, secs: 0.5 })).toEqual({ ok: false, why: 'git timed out (status, past its 0.5 s bound)' });
    expect(g.calls.map((c) => c.call?.secs)).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it('exit 142 alone counts as past the bound too (the shell\'s code, timedOut unset)', async () => {
    const g = fakeGit([['status', exit(TIMED_OUT)], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: `git timed out (status, past its ${GIT_SECS} s bound)` });
  });

  it('git not started (127): said so, never a dirty checkout', async () => {
    const g = fakeGit([['HEAD^{commit}', exit(NOT_STARTED, 'spawn git ENOENT')], ...clean]);
    expect(await checkout({ repo: 'r', run: g.run })).toEqual({ ok: false, why: 'git could not be started (spawn git ENOENT)' });
  });

  it('no secs given: the call takes git\'s own bound (boundFor), none passed', async () => {
    const g = fakeGit(clean);
    await checkout({ repo: 'r', run: g.run });
    expect(g.calls.map((c) => c.call?.secs)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('the env handed to git has no GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE, no config from the env: a hook\'s context cannot point git elsewhere', async () => {
    const g = fakeGit(clean);
    await checkout({ repo: 'r', run: g.run, env: { PATH: '/bin', GIT_DIR: 'x', GIT_WORK_TREE: 'y', GIT_INDEX_FILE: 'z', GIT_COMMON_DIR: 'c', GIT_OBJECT_DIRECTORY: 'o', GIT_ALTERNATE_OBJECT_DIRECTORIES: 'a', GIT_CONFIG_PARAMETERS: "'core.worktree'='w'", GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.worktree', GIT_CONFIG_VALUE_0: 'w', HOME: 'h' } });
    for (const c of g.calls) expect(c.call?.env).toEqual({ PATH: '/bin', HOME: 'h' });
  });
});

describe('gitEnv — the repo-locating variables dropped, everything else kept, the env given never changed', () => {
  it('drops the six, keeps the rest, copies', () => {
    const env = { GIT_DIR: '.git', GIT_AUTHOR_NAME: 't', PATH: '/bin' };
    expect(gitEnv(env)).toEqual({ GIT_AUTHOR_NAME: 't', PATH: '/bin' });
    expect(env.GIT_DIR).toBe('.git');
  });

  it('drops config given through the env too: GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT and every GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n; the config files\' own variables kept', () => {
    const env = { GIT_CONFIG_PARAMETERS: 'x', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a', GIT_CONFIG_VALUE_0: 'b', GIT_CONFIG_KEY_12: 'c', GIT_CONFIG_VALUE_12: 'd', GIT_CONFIG_GLOBAL: 'g', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_KEYS: 'k', XGIT_CONFIG_KEY_0: 'y', GIT_CONFIG_PARAMETERSX: 'z', GIT_CONFIG_KEY_0X: 'w' };
    expect(gitEnv(env)).toEqual({ GIT_CONFIG_GLOBAL: 'g', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_KEYS: 'k', XGIT_CONFIG_KEY_0: 'y', GIT_CONFIG_PARAMETERSX: 'z', GIT_CONFIG_KEY_0X: 'w' });
  });

  it('none given: process.env\'s, without them', () => {
    expect(gitEnv().PATH).toBe(process.env.PATH);
  });
});

describe('preconditionLine — a precondition not shown makes the block INCONCLUSIVE, naming why', () => {
  it('`<label>: INCONCLUSIVE — precondition: <why>`, a verdict line words.ts reads back', () => {
    const line = preconditionLine('D43 live verdict', 'M_D43 is not set');
    expect(line).toBe('D43 live verdict: INCONCLUSIVE — precondition: M_D43 is not set');
    expect(parseVerdictLine(line)).toEqual({ label: 'D43 live verdict', verdict: 'INCONCLUSIVE', why: 'precondition: M_D43 is not set' });
  });

  it('a why with a line break is refused (the SUMMARY is read line by line)', () => {
    expect(() => preconditionLine('kf live verdict', 'a\nb')).toThrow(/line break/);
  });

  it('the SUMMARY\'s exit rule reads it as no FAIL, even when a why says FAIL', () => {
    const line = preconditionLine('kf live verdict', 'FAIL in the name of a branch');
    const s: Summary = { name: 'b', runId: '1', checkout: 'OK checkout: x', labs: [], blocks: [{ block: 'kf', lines: [line] }], protectedLines: [], restore: { file: 'R', written: [] }, errors: [] };
    expect(exitCodeOf(s)).toBe(0);
  });
});
