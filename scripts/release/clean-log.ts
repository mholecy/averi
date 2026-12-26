import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMain } from '../is-main.js';

/** docs/ may hold no host path (tests/docs/path-hygiene.test.ts): a log passes through here before it is committed. */

export type Sub = readonly [path: string, label: string];

/** The longest path first: one may lie inside another. */
export function scrub(text: string, subs: readonly Sub[]): string {
  return [...subs]
    .filter(([p]) => p.length > 1)
    .sort((a, b) => b[0].length - a[0].length)
    .reduce((s, [p, label]) => s.split(p).join(label), text);
}

const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

export function hostPaths(host: { repo: string; tmp: string; home: string; real: (p: string) => string }, extra: readonly Sub[]): Sub[] {
  const both = (p: string, label: string): Sub[] => {
    const given = trim(p);
    const resolved = trim(host.real(given));
    return resolved === given ? [[given, label]] : [[given, label], [resolved, label]];
  };
  return [...both(host.repo, '<repo>'), ...both(host.tmp, '<tmp>'), ...both(host.home, '~'), ...extra.flatMap(([p, label]) => both(p, label))];
}

export function subsOf(argv: readonly string[]): Sub[] {
  return argv.map((a): Sub => {
    const at = a.lastIndexOf('=');
    if (at <= 0) throw new Error(`clean-log: <path>=<label>, not "${a}"`);
    return [a.slice(0, at), a.slice(at + 1)];
  });
}

if (isMain(import.meta.url)) {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const subs = hostPaths({ repo: fileURLToPath(new URL('../..', import.meta.url)), tmp: tmpdir(), home: homedir(), real }, subsOf(process.argv.slice(2)));
  process.stdout.write(scrub(Buffer.concat(chunks).toString('utf8'), subs));
}
