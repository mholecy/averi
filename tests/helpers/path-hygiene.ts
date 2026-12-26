import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { escapeRegExp } from '../../src/util/regex.js';

/** The forbidden fragments are built here, never written whole, so this file passes its own scan. */

export const ROOT = join(import.meta.dirname, '..', '..');

export interface Rule {
  what: string;
  re: RegExp;
}

export const SLASH = '/';
export const folded = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');

export const filesUnder = (path: string): string[] =>
  statSync(join(ROOT, path)).isDirectory() ? readdirSync(join(ROOT, path)).flatMap((name) => filesUnder(join(path, name))) : [path];

export const asOwner = (name: string): string | undefined => {
  const parts = folded(name).trim().split(/\s+/).filter((p) => p !== '');
  return parts.length >= 2 || (parts.length === 1 && [...parts[0]].length >= 4) ? parts.join(' ') : undefined;
};
export const ownerRe = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${name.split(' ').map(escapeRegExp).join('\\s+')}(?![\\p{L}\\p{N}_])`, 'iu');
function ownerAsGiven(): string | undefined {
  try {
    return execFileSync('git', ['config', 'user.name'], { cwd: ROOT, encoding: 'utf8', timeout: 10_000 }).trim();
  } catch {
    return undefined;
  }
}
export const OWNER_AS_GIVEN = ownerAsGiven();
export const OWNER = OWNER_AS_GIVEN === undefined ? undefined : asOwner(OWNER_AS_GIVEN);
export const OWNER_RULE = "the owner's name (git config user.name)";

const PATH_END = `(?=[${SLASH}'"\`\\s]|$)`;
const SEG_START = '[\\w.-]';

export const HOME_RULE = "this machine's home directory";
export function homeRule(home: string): Rule | undefined {
  if (home.split(SLASH).filter((s) => s !== '').length < 2) return undefined;
  return { what: HOME_RULE, re: new RegExp(`${escapeRegExp(folded(home))}${PATH_END}`) };
}

/**
 * fb-idb's own fixed names under the temporary folder (its constants.py): the same on every machine, so they name no
 * host.
 */
const IDB_FIXED = `idb(?:${SLASH}(?:state|pid|logs|(?:<udid>|[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})_companion\\.sock))?(?![\\w${SLASH}-]|\\.\\w)`;

const user = userInfo().username;
const machineHome = homeRule(homedir());
export const PATH_RULES: readonly Rule[] = [
  { what: 'a macOS temporary folder', re: new RegExp(`${SLASH}private${SLASH}(tmp|var)${SLASH}${SEG_START}`) },
  { what: 'a macOS per-user temporary folder', re: new RegExp(`${SLASH}var${SLASH}folders${SLASH}${SEG_START}`) },
  { what: 'a temporary folder', re: new RegExp(`(^|[\\s'"\`(=])${SLASH}tmp${SLASH}(?!${IDB_FIXED})${SEG_START}`) },
  { what: "the session's temporary root", re: new RegExp(`claude-\\d+${SLASH}`) },
  { what: 'a scratchpad path', re: new RegExp(`${SLASH}scratch` + `pad\\b`) },
  { what: 'the evidence folder', re: new RegExp('averi-' + 'evidence') },
  // Only at a path's start, so `back/home/enter` and a deep link's `myport://home/…` are no home.
  { what: 'a home directory', re: new RegExp(`(^|[^\\w.~${SLASH}-]|file:${SLASH}${SLASH})${SLASH}(Users|home)${SLASH}${SEG_START}`) },
  // A simulator runtime's image mounts under CoreSimulator/Volumes/ are the same on every host.
  { what: 'a mounted volume', re: new RegExp(`(?<!CoreSimulator)${SLASH}Volumes${SLASH}${SEG_START}`) },
  ...(machineHome === undefined ? [] : [machineHome]),
  { what: "the user's home as ~user/", re: new RegExp(`~${escapeRegExp(folded(user))}${SLASH}`) },
  ...(OWNER === undefined ? [] : [{ what: OWNER_RULE, re: ownerRe(OWNER) }]),
];

export const SAMPLES: readonly Rule[] = [
  {
    what: `a made-up home: ${['me', 'lab', 'tester', 'a b'].map((n) => `${SLASH}Users${SLASH}${n}`).join(', ')}, ${SLASH}home${SLASH}x`,
    re: new RegExp(`${SLASH}(Users${SLASH}(me|lab|tester|a b)|home${SLASH}x)${PATH_END}`, 'g'),
  },
  { what: 'a made-up temporary file: /tmp/x…, /tmp/App.app, /tmp/averi-test-baselines, /var/folders/x/', re: new RegExp(`(?<![\\w.-])${SLASH}tmp${SLASH}(x|App\\.app|averi-test-baselines)\\b|${SLASH}var${SLASH}folders${SLASH}x${SLASH}`, 'g') },
];

export const rulesHitting = (rules: readonly Rule[], line: string, file: string): string[] => {
  const samples = file.startsWith('tests/') ? SAMPLES : [];
  const scrubbed = samples.reduce((l, sample) => l.replace(sample.re, '<sample>'), folded(line));
  return rules.filter((f) => f.re.test(scrubbed)).map((f) => f.what);
};

export const hitsIn = (files: readonly string[], rules: readonly Rule[]): string[] =>
  files.flatMap((file) =>
    readFileSync(join(ROOT, file), 'utf8')
      .split('\n')
      .flatMap((line, i) => rulesHitting(rules, line, file).map((what) => `${file}:${i + 1}: ${what}`)),
  );
