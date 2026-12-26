import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import { corpus, LEAD, linePointers, logicalLines, ROOT } from '../helpers/comments.js';

/** The compiler does not read comments: a pointer whose target was renamed would dangle unnoticed. */

/** Let through by exact path; remove a line once its note is tracked. */
const UNDECIDED_BUG_NOTES: ReadonlySet<string> = new Set<string>([]);

const { files: FILES, codeWords: CODE_WORDS } = corpus();
const filesUnder = (dir: string): string[] => FILES.filter((f) => f.startsWith(`${dir}/`));

const SRC = filesUnder('src').filter((f) => f.endsWith('.ts'));
const TESTS = filesUnder('tests').filter((f) => f.endsWith('.ts'));
const SCRIPTS = filesUnder('scripts').filter((f) => f.endsWith('.ts'));
const SOURCES = [...SRC, ...SCRIPTS, ...TESTS];
// This file's own examples name nothing.
const PROSE = [...SRC, ...SCRIPTS, ...TESTS.filter((f) => f !== 'tests/docs/references.test.ts'), 'ARCHITECTURE.md', 'README.md', 'SETUP.md', 'AGENTS.md', 'CLAUDE.md', 'docs/release.md', 'docs/verification.md', ...filesUnder('skill').filter((f) => f.endsWith('.md')), ...filesUnder('docs/adr').filter((f) => f.endsWith('.md'))];

const text = new Map<string, string>();
const read = (file: string): string => {
  let t = text.get(file);
  if (t === undefined) text.set(file, (t = readFileSync(join(ROOT, file), 'utf8')));
  return t;
};

const escape = (s: string): string => s.replace(/[$]/g, '\\$');
const MEMBER = (name: string): string => `^\\s*(?:(?:private|protected|public|static|readonly|async|get|set|override)\\s+)*\\*?${escape(name)}\\??\\s*[(:<=]`;
const declaredAt = (source: string, name: string): number =>
  source.search(
    new RegExp(
      `\\b(?:function\\*?|const|let|var|class|interface|type|enum)\\s+${escape(name)}\\b` + `|export\\s*\\{[^}]*\\b${escape(name)}\\b` + `|${MEMBER(name)}`,
      'm',
    ),
  );
const inFirstLine = (body: string, name: string): boolean => new RegExp(`[{,]\\s*${escape(name)}\\??\\s*:`).test(body.split('\n')[0]);

/** Blanked at the same length, so offsets hold. */
const withoutImports = (source: string): string => source.replace(/^import\b[^;]*;/gm, (m) => m.replace(/[^\n]/g, ' '));

function resolves(file: string, symbol: string, from: string): boolean {
  const [head, ...members] = symbol.split('.');
  const pool = file.startsWith('tests/')
    ? TESTS
    : file.startsWith('scripts/')
      ? SCRIPTS
      : from.startsWith('tests/') || from.startsWith('scripts/')
        ? [...SRC, ...TESTS, ...SCRIPTS]
        : SRC;
  const names = owners(file, from);
  return pool.some((f) => {
    if (!names(f)) return false;
    const source = withoutImports(read(f));
    const at = declaredAt(source, head);
    if (at < 0) return false;
    const rest = source.slice(at);
    const end = rest.slice(1).search(/^(?:export\s|function\s|const\s|let\s|class\s|interface\s|type\s)/m);
    const body = end < 0 ? rest : rest.slice(0, end + 1);
    return members.every((m) => declaredAt(body, m) >= 0 || inFirstLine(body, m));
  });
}

const owners = (file: string, from: string) => {
  if (file.startsWith('../') || file.startsWith('./')) {
    const exact = normalize(join(dirname(from), file));
    return (f: string) => f === exact;
  }
  return (f: string) => f === file || f.endsWith(`/${file}`);
};

/** An acronym (iOS, WDA) or a plain word is no name. */
const CAMEL = /^(?:[a-z]+|[A-Z][a-z]+)[A-Z][\w$]*$/;
const camelName = (name: string): boolean => CAMEL.test(name) && /.[A-Z][a-z]/.test(name);

const IDENT = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
const identOf = (quoted: string): string | undefined => {
  const name = quoted.replace(/\([^()]*\)$/, '');
  return IDENT.test(name) ? name : undefined;
};

const holds = (file: string, name: string, from: string): boolean => {
  const names = owners(file, from);
  return SOURCES.filter(names).some((f) => name.split('.').every((part) => CODE_WORDS.get(f)?.has(part)));
};

interface Named {
  at: number;
  end: number;
  ref: string;
}

/** Matched from the start of a run of path characters only: trying every start of a long run is quadratic. */
function possessives(text: string, from: string): Named[] {
  const out: Named[] = [];
  for (const m of text.matchAll(/(?<![\w./-])([\w./-]+\.m?ts)`?(?:'s|’s) (?:([A-Za-z_$][\w$]*)|`([^`\n]+)`)/g)) {
    const [, file, word, quoted] = m;
    const name = word !== undefined ? (camelName(word) ? word : undefined) : identOf(quoted);
    if (name !== undefined && !holds(file, name, from)) out.push({ at: m.index, end: m.index + m[0].length, ref: `${file}'s ${name}` });
  }
  return out;
}

function parentheticals(text: string, from: string): Named[] {
  const out: Named[] = [];
  for (const m of text.matchAll(/`([^`\n]+)` \(`?([\w./-]+\.m?ts)`?\)/g)) {
    const name = identOf(m[1]);
    if (name !== undefined && !holds(m[2], name, from)) out.push({ at: m.index, end: m.index + m[0].length, ref: m[0] });
  }
  return out;
}

/** A pointer on a single line is the line pass's; only one straddling the join counts here. */
function acrossBreak(lines: readonly { line: number; text: string }[], find: (text: string) => Named[]): { line: number; ref: string }[] {
  return lines.slice(0, -1).flatMap(({ line, text }, i) => {
    const head = text.trimEnd();
    const join = head.length;
    return find(`${head} ${lines[i + 1].text.replace(LEAD, '')}`)
      .filter((p) => p.at < join && p.end > join)
      .map((p) => ({ line, ref: p.ref }));
  });
}

function namedIn(source: string, file: string, find: (text: string, from: string) => Named[]): string[] {
  const lines = logicalLines(source);
  const onLines = lines.flatMap(({ line, text }) => find(text, file).map((p) => ({ line, ref: p.ref })));
  return [...onLines, ...acrossBreak(lines, (text) => find(text, file))].map(({ line, ref }) => `${file}:${line}  ${ref}`);
}

function references(pattern: RegExp): { where: string; ref: string; groups: string[] }[] {
  return PROSE.flatMap((file) =>
    logicalLines(read(file)).flatMap(({ line, text }) => [...text.matchAll(pattern)].map((m) => ({ where: `${file}:${line}`, ref: m[0], groups: m.slice(1) }))),
  );
}

describe('how a reference resolves', () => {
  it('a pointer written in scripts/ resolves against src/, scripts/ and tests/, `../` taken from where it is written', () => {
    expect(resolves('../rejudge-failures.ts', 'failuresOf', 'scripts/truth/batch/standing.ts')).toBe(true);
    expect(resolves('scripts/truth/lab-device.ts', 'FocusRead', 'scripts/truth/live-cases.ts')).toBe(true);
    expect(resolves('../rejudge-failures.ts', 'failuresOf', 'scripts/truth/batch/deeper/x.ts')).toBe(false);
  });

  it('a pointer into scripts/ resolves against the scripts wherever it is written (a doc, src/)', () => {
    expect(resolves('scripts/truth/batch/preconditions.ts', 'checkout', 'docs/verification.md')).toBe(true);
    expect(resolves('scripts/truth/batch/preconditions.ts', 'checkout', 'src/verify/capture.ts')).toBe(true);
    expect(resolves('scripts/truth/batch/preconditions.ts', 'noSuchCheck', 'docs/verification.md')).toBe(false);
  });

  it('a member of a one-line object resolves (`EXIT.nothingDone`); one it does not hold, or a name its file does not declare, does not', () => {
    expect(resolves('words.ts', 'EXIT.nothingDone', 'scripts/truth/batch/select.ts')).toBe(true);
    expect(resolves('words.ts', 'EXIT.nothingMuch', 'scripts/truth/batch/select.ts')).toBe(false);
    expect(resolves('live-chooser.ts', 'FocusRead', 'scripts/truth/live-cases.ts')).toBe(false);
  });

  it("`path.ts's camelName` names a file that exists and a word its code holds; an acronym or a plain word after it is no name", () => {
    const from = 'src/adapters/simulator-reboot.ts';
    expect(possessives("(run/app-health.ts's appAlive: unknown line", from).map((p) => p.ref)).toEqual([]);
    expect(possessives("lab-run.ts's iOS counterpart, baseline.ts's WDA run, live.ts's own groups", from).map((p) => p.ref)).toEqual([]);
    expect(possessives("run/app-health.ts's appGone line", from).map((p) => p.ref)).toEqual(["run/app-health.ts's appGone"]);
    expect(possessives("run/no-such-file.ts's appAlive line", from).map((p) => p.ref)).toEqual(["run/no-such-file.ts's appAlive"]);
  });

  it("``path.ts's `name` `` names a word its file's code holds, whatever its case; a name the file does not hold, or a file that is none, is named", () => {
    const from = 'docs/verification.md';
    expect(possessives("lab-run.ts's `LIVE_SECS`, run/app-health.ts’s `appAlive()`, words.ts's `EXIT.nothingDone`, live.ts's `--only all`", from).map((p) => p.ref)).toEqual([]);
    expect(possessives("lab-run.ts's `LIVE_MINS` and run/app-health.ts's `alive`", from).map((p) => p.ref)).toEqual(["lab-run.ts's LIVE_MINS", "run/app-health.ts's alive"]);
    expect(possessives("words.ts's `EXIT.nothingMuch`, no-such-file.ts's `LIVE_SECS`", from).map((p) => p.ref)).toEqual(["words.ts's EXIT.nothingMuch", "no-such-file.ts's LIVE_SECS"]);
  });

  it('"`name` (path.ts)" names a word its file\'s code holds; a name the file does not hold, or a file that is none, is named', () => {
    const from = 'docs/adr/0041-an-android-link-names-the-chooser-in-front.md';
    expect(parentheticals('`LIVE_SECS` (lab-run.ts), `appAlive()` (run/app-health.ts), `--only` (live.ts)', from).map((p) => p.ref)).toEqual([]);
    expect(parentheticals('`LIVE_MINS` (lab-run.ts) and `LIVE_SECS` (no-such-file.ts)', from).map((p) => p.ref)).toEqual(['`LIVE_MINS` (lab-run.ts)', '`LIVE_SECS` (no-such-file.ts)']);
  });

  it('a file in backticks is read as the file: "`path.ts`\'s `name`" and "`name` (`path.ts`)"', () => {
    const from = 'docs/adr/0041-an-android-link-names-the-chooser-in-front.md';
    expect(possessives("`lab-run.ts`'s `LIVE_SECS`, `run/app-health.ts`’s appAlive", from).map((p) => p.ref)).toEqual([]);
    expect(possessives("`lab-run.ts`'s `LIVE_MINS`", from).map((p) => p.ref)).toEqual(["lab-run.ts's LIVE_MINS"]);
    expect(parentheticals('`LIVE_SECS` (`lab-run.ts`)', from).map((p) => p.ref)).toEqual([]);
    expect(parentheticals('`LIVE_MINS` (`lab-run.ts`)', from).map((p) => p.ref)).toEqual(['`LIVE_MINS` (`lab-run.ts`)']);
  });

  it('a name with arguments is read as the name: "`askedOf(group)`"', () => {
    const from = 'docs/verification.md';
    expect(possessives("lab-run.ts's `askedOf(group)`", from).map((p) => p.ref)).toEqual([]);
    expect(parentheticals('`askedMuch(group)` (lab-run.ts)', from).map((p) => p.ref)).toEqual(['`askedMuch(group)` (lab-run.ts)']);
  });

  it('a pointer split across a line break is read whole and named at its first line; one on a single line is left to the line pass', () => {
    const from = 'src/adapters/simulator-reboot.ts';
    const comment = ['/**', " * Read by run/app-health.ts's", " * `alive`, then lab-run.ts's `LIVE_MINS`, then lab-run.ts's", ' * `LIVE_SECS`.', ' */'].join('\n');
    expect(acrossBreak(logicalLines(comment), (text) => possessives(text, from))).toEqual([{ line: 2, ref: "run/app-health.ts's alive" }]);
    const markdown = ['Asked by `askedOf` (lab-run.ts), then `LIVE_MINS`', '(`lab-run.ts`) and `LIVE_SECS`', '(lab-run.ts).'].join('\n');
    expect(acrossBreak(logicalLines(markdown), (text) => parentheticals(text, from))).toEqual([{ line: 1, ref: '`LIVE_MINS` (`lab-run.ts`)' }]);
  });

  it('a file of the prose is read on its lines and across their breaks: a dangling pointer on one line and one split over two are both named', () => {
    const from = 'docs/verification.md';
    const source = ["Kept by lab-run.ts's `LIVE_MINS`, then by lab-run.ts's", '`LIVE_HOURS`.'].join('\n');
    expect(namedIn(source, from, possessives)).toEqual([`${from}:1  lab-run.ts's LIVE_MINS`, `${from}:1  lab-run.ts's LIVE_HOURS`]);
  });
});

describe('references in the prose', () => {
  it('every file.ts#symbol names a symbol its file declares — and every bare #symbol continuing a list after one (`a.ts#x`, `#y`)', () => {
    // A trailing dot ends the sentence, not the symbol; after ( or ]( a # is an anchor or an aside.
    const dangling = PROSE.flatMap((file) =>
      logicalLines(read(file)).flatMap(({ line, text }) => {
        let last: string | undefined;
        const out: string[] = [];
        for (const m of text.matchAll(/([\w./-]+\.ts)?(?<![\w\]]\(|\])#([A-Za-z_$][\w$]*(?:\.[\w$]+)*)/g)) {
          const bare = m[1] === undefined;
          if (bare && (last === undefined || !/[\s`/,]/.test(text[m.index - 1] ?? ''))) continue;
          const owner = m[1] ?? last!;
          last = owner;
          // CLAUDE.md's own example of the spelling.
          if (file === 'CLAUDE.md' && m[0] === 'path.ts#symbol') continue;
          if (!resolves(owner, m[2], file)) out.push(`${file}:${line}  ${bare ? `${owner} … ${m[0]}` : m[0]}`);
        }
        return out;
      }),
    );
    expect(dangling).toEqual([]);
  });

  const namedInProse = (find: (text: string, from: string) => Named[]): string[] => PROSE.flatMap((file) => namedIn(read(file), file, find));

  it("every `path.ts's camelName` and ``path.ts's `name` `` names a file that exists and a word of its code", () => {
    expect(namedInProse(possessives)).toEqual([]);
  });

  it('"`name` (path.ts)" names a word of its file\'s code', () => {
    expect(namedInProse(parentheticals)).toEqual([]);
  });

  it('the markdown of the prose points at no line (`live.ts:264`, `#L12`, "line 40 of x.ts")', () => {
    const pointers = PROSE.filter((f) => f.endsWith('.md')).flatMap((file) => logicalLines(read(file)).flatMap(({ line, text }) => linePointers(text).map((p) => `${file}:${line}  ${p}`)));
    expect(pointers).toEqual([]);
  });

  it('every docs/bugs note is tracked by git', () => {
    const tracked = new Set(execFileSync('git', ['ls-files', 'docs/bugs'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean));
    const cited = references(/docs\/bugs\/[\w.-]+?\.md/g);
    const dangling = cited.filter(({ ref }) => !tracked.has(ref) && !UNDECIDED_BUG_NOTES.has(ref)).map(({ where, ref }) => `${where}  ${ref}`);
    expect(dangling).toEqual([]);
    const stale = [...UNDECIDED_BUG_NOTES].filter((note) => tracked.has(note) || !cited.some(({ ref }) => ref === note));
    expect(stale).toEqual([]);
  });

  it('every docs/adr record named exists', () => {
    const records = new Set(filesUnder('docs/adr'));
    const dangling = references(/docs\/adr\/[\w.-]+?\.md/g).filter(({ ref }) => !records.has(ref)).map(({ where, ref }) => `${where}  ${ref}`);
    expect(dangling).toEqual([]);
  });
});
