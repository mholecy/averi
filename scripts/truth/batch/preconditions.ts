import { GIT_SECS, NOT_STARTED, TIMED_OUT, type CallResult, type Run } from './bounded.js';
import { nodeFs, type BatchFs } from './io.js';
import { firstLineOf, nameInLine, verdictLine } from './words.js';

export type Precondition = { ok: true } | { ok: false; why: string };

export type CheckoutPrecondition = { ok: true; head: string } | { ok: false; why: string };

export const SHOWN_PATHS = 3;

export const shortSha = (sha: string): string => sha.slice(0, 8);

/** A batch started inside a git hook inherits these, and git would then read that repo, not the one named. */
const REPO_LOCATING = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'] as const;

/** Config passed down by git's -c: a core.worktree there points git at another worktree. */
const ENV_CONFIG = /^GIT_CONFIG_(?:PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)$/;

export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of REPO_LOCATING) delete copy[name];
  for (const name of Object.keys(copy)) if (ENV_CONFIG.test(name)) delete copy[name];
  return copy;
}

export interface Git {
  repo: string;
  run: Run;
  env?: NodeJS.ProcessEnv;
  secs?: number;
  fs?: BatchFs;
}

const ofStderr = (err: string, told: (line: string) => string): string => (firstLineOf(err) === '' ? '' : told(firstLineOf(err)));

const said = (err: string): string => ofStderr(err, (line) => ` (${line})`);

const git = (g: Git, args: readonly string[]): Promise<CallResult> => g.run('git', ['-C', g.repo, ...args], { env: gitEnv(g.env), secs: g.secs });

function unanswered(g: Git, call: string, r: CallResult): string | undefined {
  if (r.timedOut || r.code === TIMED_OUT) return `git timed out (${call}, past its ${g.secs ?? GIT_SECS} s bound)`;
  if (r.code === NOT_STARTED) return `git could not be started${said(r.err)}`;
  return undefined;
}

const exitOf = (r: CallResult): string => `exit ${r.code}${ofStderr(r.err, (line) => `: ${line}`)}`;

/** A folder inside another checkout would have git read that one. */
async function topRefusal(g: Git): Promise<string | undefined> {
  const top = await git(g, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return failed(g, 'rev-parse --show-toplevel', top);
  const at = firstLineOf(top.out);
  const fs = g.fs ?? nodeFs;
  return fs.real(at) === fs.real(g.repo) ? undefined : `${nameInLine(g.repo)} is not the top of a git checkout (top is ${at})`;
}

const failed = (g: Git, call: string, r: CallResult): string => unanswered(g, call, r) ?? `git ${call} failed (${exitOf(r)})`;

/** An entry is `XY <path>`, NUL-ended; a rename or a copy is followed by its origin path. */
function changedPaths(porcelainZ: string): string[] {
  const entries = porcelainZ.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === '') continue;
    paths.push(nameInLine(entry.slice(3)));
    if (/[RC]/.test(entry.slice(0, 2))) i++;
  }
  return paths;
}

function shownPaths(paths: readonly string[]): string {
  const shown = paths.slice(0, SHOWN_PATHS).join(', ');
  return paths.length > SHOWN_PATHS ? `${shown} and ${paths.length - SHOWN_PATHS} more` : shown;
}

/** A detached HEAD on main's commit passes too: the code is the same. */
export async function checkout(g: Git): Promise<CheckoutPrecondition> {
  const outside = await topRefusal(g);
  if (outside !== undefined) return { ok: false, why: outside };
  const head = await git(g, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head.code !== 0) return { ok: false, why: failed(g, 'rev-parse HEAD', head) };
  const headSha = head.out.trim();
  const whys: string[] = [];
  const main = await git(g, ['rev-parse', '--verify', 'refs/heads/main^{commit}']);
  if (main.code !== 0) whys.push(unanswered(g, 'rev-parse main', main) ?? `the repo has no branch main (git rev-parse: ${exitOf(main)})`);
  else {
    const mainSha = main.out.trim();
    if (mainSha !== headSha) whys.push(`the checkout's HEAD (${shortSha(headSha)}) is not main's (${shortSha(mainSha)}) — git switch main, then rerun`);
  }
  // --no-optional-locks: a read of the status never takes the index lock.
  const status = await git(g, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=no']);
  if (status.code !== 0) whys.push(failed(g, 'status', status));
  else {
    const paths = changedPaths(status.out);
    if (paths.length > 0) whys.push(`the checkout has ${paths.length} modified tracked file(s) (${shownPaths(paths)}) — the batch runs main as committed`);
  }
  return whys.length === 0 ? { ok: true, head: headSha } : { ok: false, why: whys.join('; ') };
}

/** A clean checkout of main is not enough: HEAD and main may have moved together. */
export async function heldCheckout(g: Git & { head: string }): Promise<Precondition> {
  const now = await checkout(g);
  if (!now.ok) return now;
  return now.head === g.head ? { ok: true } : { ok: false, why: `the checkout's HEAD (${shortSha(now.head)}) is not the commit the run started on (${shortSha(g.head)}) — rerun` };
}

export const preconditionLine = (label: string, why: string): string => verdictLine(label, 'INCONCLUSIVE', `precondition: ${why}`);
