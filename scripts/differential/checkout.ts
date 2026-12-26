import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** A directory found in place is someone's: used only as a clean checkout of the wanted commit, and never removed. */
export function codeRoot(repo: string, spec: string, role: string, worktrees: string): { root: string; cleanup?: () => void } {
  if (existsSync(join(spec, 'src/mcp/tools.ts'))) return { root: resolve(spec) };
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      throw new Error(`git ${args.join(' ')}: ${gitReason(e as { stderr?: string; message: string })}`);
    }
  };
  const full = git('-C', repo, 'rev-parse', `${spec}^{commit}`);
  const sha = full.slice(0, 7);
  const root = join(worktrees, `differential-${role}-${sha}`);
  if (existsSync(root)) {
    let top: string | undefined;
    let head: string | undefined;
    try {
      top = git('-C', root, 'rev-parse', '--show-toplevel');
      head = git('-C', root, 'rev-parse', 'HEAD');
    } catch {
      // not a git checkout: refused below
    }
    if (top === undefined || realpathSync(top) !== realpathSync(root)) throw new Error(`checkout: ${root} is in place but no checkout of its own — remove it or pick another directory`);
    if (head !== full) throw new Error(`checkout: ${root} is in place at ${head?.slice(0, 7)}, not ${sha} — remove it or pick another directory`);
    // node_modules is the link this file makes, untracked where the commit's .gitignore names only a directory
    const changed = git('-C', root, 'status', '--porcelain', '--', '.', ':(exclude)node_modules');
    if (changed !== '') throw new Error(`checkout: ${root} is in place at ${sha} with changes of its own (${changed.split('\n')[0].trim()}) — remove it or pick another directory`);
    return { root };
  }
  git('-C', repo, 'worktree', 'add', '--detach', root, full);
  symlinkSync(realpathSync(join(repo, 'node_modules')), join(root, 'node_modules'));
  return { root, cleanup: () => execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', root], { stdio: 'ignore' }) };
}

export function gitReason(err: { stderr?: string | Buffer; message: string }): string {
  const tail = String(err.stderr ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .slice(-3);
  return tail.length > 0 ? tail.join(' | ') : err.message.split('\n')[0];
}
