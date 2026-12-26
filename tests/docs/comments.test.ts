import { describe, expect, it } from 'vitest';
import { codeOf, commentBlocksOf, commentsOf, corpus, existing, lineAt, linePointers, titlesOf, wordsOf, type CommentBlock, type Line } from '../helpers/comments.js';

/** Each rule names its hits as file:line rule fragment; a fix rewords the comment, never the rule. */

interface Checkout {
  files: ReadonlySet<string>;
  tails: ReadonlySet<string>;
  dirs: ReadonlySet<string>;
  pathsSorted: readonly string[];
  words: ReadonlySet<string>;
}

const checkoutOf = (files: readonly string[], words: ReadonlySet<string>): Checkout => {
  const dirs = new Set<string>();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const tails = new Set<string>();
  for (const f of files) for (let i = f.indexOf('/'); i >= 0; i = f.indexOf('/', i + 1)) tails.add(f.slice(i + 1));
  return { files: new Set(files), tails, dirs, pathsSorted: [...files, ...dirs].sort(), words };
};

const startsSome = (ctx: Checkout, prefix: string): boolean => {
  let lo = 0;
  let hi = ctx.pathsSorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ctx.pathsSorted[mid] < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo < ctx.pathsSorted.length && ctx.pathsSorted[lo].startsWith(prefix);
};

const MINIATURE = 'a file of the miniature checkout tests/truth/side-cache.test.ts writes to a temporary folder';
/** Paths the comments name on purpose; an entry nothing names, or the checkout holds, is stale. */
const OUT_OF_REPO: ReadonlyMap<string, string> = new Map([
  ['src/a.ts', MINIATURE],
  ['src/a2.ts', MINIATURE],
  ['src/b.ts', MINIATURE],
  ['src/c.ts', MINIATURE],
  ['tests/fixtures/truth/cell.json', MINIATURE],
  ['tests/fixtures/dumpsys.txt', MINIATURE],
]);

const ROOTS = 'src|scripts|tests|docs|fixtures|skill';
const ROOTED = new RegExp(`(?<![\\w./@-])((?:${ROOTS})/[\\w./@-]*[\\w@])([.-]?[*{<…])?`, 'g');
const BARE_TS = new RegExp(`(?<![\\w./@<>*{}…-])((?:[\\w-]+/)*[\\w.-]+\\.m?ts)(?![\\w/])`, 'g');

function missingPaths(text: string, ctx: Checkout): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ROOTED)) {
    const [, p, pattern] = m;
    if (ctx.files.has(p) || ctx.dirs.has(p) || OUT_OF_REPO.has(p)) continue;
    // A pattern's head, or a record named by its number.
    if (pattern !== undefined ? startsSome(ctx, p) : startsSome(ctx, `${p}-`)) continue;
    if (p.endsWith('.js') && ctx.files.has(p.replace(/\.js$/, '.ts'))) continue;
    out.push(p);
  }
  for (const m of text.matchAll(BARE_TS)) {
    const p = m[1];
    if (new RegExp(`^(?:${ROOTS})/`).test(p) || OUT_OF_REPO.has(p)) continue;
    if (ctx.files.has(p) || ctx.tails.has(p)) continue;
    out.push(p);
  }
  return out;
}

/** Names no code of this repo holds; an entry the code holds, or no comment cites, is stale. */
const EXTERNAL_NAMES: readonly { origin: string; why: string; names: readonly string[] }[] = [
  { origin: 'adb', why: 'its quoting, which averi mirrors', names: ['escape_arg'] },
];

const EXTERNAL: ReadonlySet<string> = new Set(EXTERNAL_NAMES.flatMap((g) => g.names));
const IDENT = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

const PLATFORM_OWNERS = ['UIKit', 'Material', 'Pressable'];
const PLATFORM_POSSESSIVE = new RegExp(`\\b(?:${PLATFORM_OWNERS.join('|')})(?:'s|’s) $`);

function backticked(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const name = m[1].replace(/\(\)$/, '');
    if (!IDENT.test(name)) continue;
    if (PLATFORM_POSSESSIVE.test(text.slice(0, m.index))) continue;
    out.push(name);
  }
  return out;
}

const unknownNames = (text: string, ctx: Checkout): string[] =>
  backticked(text).filter((name) => !EXTERNAL.has(name) && !name.split('.').every((part) => ctx.words.has(part)));

const REVIEW_LABELS = [/\breview round \d+\b/gi, /\bcode[- ]review\b/gi, /\b(?:BLOCKER|MAJOR|MINOR|NIT)-\d+\b/g, /\ba review found\b/gi, /\bthe reviewer(?:'s|’s)/gi];
/** Ids a review label may follow: backlog, decision, slice, finding and lab ids, an ADR, a lab round. */
const OWNED = /(?:\b(?:[ADTPSHFGKLR]|LE|LV|NI)\d+[a-z]?\d*(?:'s|’s)?|\bADR \d{4}|\blab [\w-]+(?:'s|’s)?|\bround \d+(?:'s|’s))[\s,(]*$/;
const CALLER_PHRASES = [/\b(?:the|its) (?:one|only|sole) (?:reader|writer|producer|caller)s?\b/gi, /\b(?:used|called) (?:only )?by\b/gi];

const reviewLabelMatches = (text: string): RegExpMatchArray[] => REVIEW_LABELS.flatMap((re) => [...text.matchAll(re)].filter((m) => !OWNED.test(text.slice(0, m.index))));
const callerPhraseMatches = (text: string): RegExpMatchArray[] => CALLER_PHRASES.flatMap((re) => [...text.matchAll(re)]);
const reviewLabels = (text: string): string[] => reviewLabelMatches(text).map((m) => m[0]);
const callerPhrases = (text: string): string[] => callerPhraseMatches(text).map((m) => m[0]);

function staleEntries(prose: readonly Line[], ctx: Checkout): string[] {
  // The guard's own text cites every entry, so only the rest of the prose counts.
  const held = prose.filter((l) => !GUARD.has(l.file));
  const named = new Set(held.flatMap((l) => backticked(l.text)));
  const staleOut = [...OUT_OF_REPO.keys()].filter((p) => !held.some((l) => l.text.includes(p)) || ctx.files.has(p) || ctx.dirs.has(p));
  const staleNames = [...EXTERNAL].filter((n) => !named.has(n) || n.split('.').every((part) => ctx.words.has(part)));
  return [...staleOut, ...staleNames];
}

/** Their examples name nothing on purpose. */
const GUARD = new Set(['tests/docs/comments.test.ts', 'tests/docs/references.test.ts', 'tests/helpers/comments.ts']);

const hits = (lines: readonly Line[], rule: string, find: (text: string) => string[]): string[] =>
  lines.filter((l) => !GUARD.has(l.file)).flatMap((l) => find(l.text).map((f) => `${l.file}:${l.line}  ${rule}  ${f}`));

const MAX_COMMENT_LINES = 5;

const overlong = (blocks: readonly CommentBlock[]): string[] =>
  blocks.filter((b) => b.starts.length > MAX_COMMENT_LINES).map((b) => `${b.file}:${b.line}  too long  ${b.starts.length} lines`);

const blockHits = (blocks: readonly CommentBlock[], rule: string, find: (text: string) => RegExpMatchArray[]): string[] =>
  blocks.filter((b) => !GUARD.has(b.file)).flatMap((b) => find(b.text).map((m) => `${b.file}:${lineAt(b, m.index!)}  ${rule}  ${m[0]}`));

const PIN_CTX = checkoutOf(
  ['src/verify/capture.ts', 'docs/adr/0044-a-case-declares-its-reads.md', 'tests/fixtures/truth/ios/blur-menu.idb.json', 'tests/differential/golden/base.known.ts', 'src/util/sleep.ts'],
  new Set(['clipThenInset', 'Modifier', 'clickable', 'appAlive']),
);

describe('what the guard reads', () => {
  it('every comment once — a trailing one and one alone in a block included — its lead dropped, a path wrapped before its extension joined', () => {
    const source = ['/** Head, see tests/verify/baseline-confirmation', ' * .test.ts too. */', 'const a = 1; // trailing', 'try {', '  a;', '} catch {', '  // alone', '}', "const s = '// not a comment';"].join('\n');
    expect(commentsOf('x.ts', source).map(({ line, text }) => `${line} ${text}`)).toEqual(['1 Head, see tests/verify/baseline-confirmation.test.ts too.', '3 trailing', '7 alone']);
  });

  it('a comment whole: its lines joined by one space, each hit placed on the line it starts on', () => {
    const [block] = commentBlocksOf('x.ts', ['/**', ' * Read here, the one', ' *', ' * reader of those marks.', ' */'].join('\n'));
    expect(block.text).toBe('Read here, the one reader of those marks.');
    const [m] = callerPhraseMatches(block.text);
    expect([m[0], lineAt(block, m.index!)]).toEqual(['the one reader', 2]);
  });

  it('`//` comments on consecutive lines are one comment: a phrase wrapped across them is read whole', () => {
    const source = ['const a = 1;', '// Review', '// round 4 kept it; the one', '  // reader of it', '', '// apart'].join('\n');
    const blocks = commentBlocksOf('x.ts', source);
    expect(blocks.map((b) => `${b.line} ${b.text}`)).toEqual(['2 Review round 4 kept it; the one reader of it', '6 apart']);
    const [m] = callerPhraseMatches(blocks[0].text);
    expect([reviewLabels(blocks[0].text), m[0], lineAt(blocks[0], m.index!)]).toEqual([['Review round 4'], 'the one reader', 3]);
  });

  it('the files: a listed file the working tree deleted is none', () => {
    expect(existing(['package.json', 'tests/no-such-file-a65.ts'])).toEqual(['package.json']);
  });

  it("the titles: describe, it and test, and of X.each its title and each inline row's first string", () => {
    const source = ["describe('a group', () => {", "  it.skip('a test', () => {});", '  it.each([', "    ['row one', 1],", "    ['row two', 2],", "  ])('%s: each', () => {});", "  helper('not a title');", '});'].join('\n');
    expect(titlesOf('x.test.ts', source).map(({ line, text }) => `${line} ${text}`)).toEqual(['1 a group', '2 a test', '6 %s: each', '4 row one', '5 row two']);
  });

  it("code words: a string's words kept, a comment's and a test title's not, and the word after an escape", () => {
    const source = "const shown = '\\nappAlive: yes'; // hiddenWord\nit('titleWord', () => shown);\nit.each([['rowWord', 1]])('%s', () => {});";
    const words = wordsOf(codeOf('x.test.ts', source));
    expect([...words].filter((w) => ['shown', 'appAlive', 'yes', 'hiddenWord', 'titleWord', 'rowWord'].includes(w)).sort()).toEqual(['appAlive', 'shown', 'yes']);
  });
});

describe('the comment rules, each on what it names and what it keeps', () => {
  it('(a) a path that is not there is named; a file, a directory, a pattern, a record by its number, a .js import of a .ts, and an outside path on the list are kept', () => {
    expect(missingPaths('see src/verify/capturing.ts and src/are no waits', PIN_CTX)).toEqual(['src/verify/capturing.ts', 'src/are']);
    expect(missingPaths('a bare capturing.ts', PIN_CTX)).toEqual(['capturing.ts']);
    expect(
      missingPaths(
        'src/verify/capture.ts, src/verify/, tests/fixtures/truth/ios/blur-menu.{idb,wda}.json, tests/fixtures/truth/ios/blur-*.json, docs/adr/0044, src/util/sleep.js, tests/differential/golden/<family>.known.ts, capture.ts, src/a.ts',
        PIN_CTX,
      ),
    ).toEqual([]);
  });

  it('(b) a line pointer is named in each of its forms; a time, a ratio and a symbol pointer are kept', () => {
    expect(linePointers('see capture.ts:120 and live.ts:201-270, README.md#L12, and line 40 of x.ts')).toEqual(['capture.ts:120', 'live.ts:201', '#L12', 'line 40 of x.ts']);
    expect(linePointers('at 12:30, 16:9, capture.ts#clipThenInset, the line 239 of the band')).toEqual([]);
  });

  it("(c) a backticked name no code holds is named; a code word, a dotted chain of them and a platform's possessive are kept", () => {
    expect(unknownNames('its `homeFocus`, `preLen()`', PIN_CTX)).toEqual(['homeFocus', 'preLen']);
    expect(unknownNames("Foo's `madeUpName`, Lab's `otherMadeUp`", PIN_CTX)).toEqual(['madeUpName', 'otherMadeUp']);
    const source = "it('reads `noSuchReader` once', () => { clipThenInset(); });";
    const fileCtx = checkoutOf([], wordsOf(codeOf('x.test.ts', source)));
    expect(titlesOf('x.test.ts', source).flatMap((t) => unknownNames(t.text, fileCtx))).toEqual(['noSuchReader']);
    expect(unknownNames("`clipThenInset`, `Modifier.clickable`, UIKit's `UIScrollView`, `a value with spaces`, `JJan `", PIN_CTX)).toEqual([]);
  });

  it('(e) a comment of six lines is named, one of five is kept, blank lines not counted', () => {
    const block = (n: number): string => ['/**', ...Array.from({ length: n }, (_, i) => ` * word ${i}`), ' *', ' */'].join('\n');
    expect(overlong(commentBlocksOf('x.ts', block(5)))).toEqual([]);
    expect(overlong(commentBlocksOf('x.ts', block(6)))).toEqual(['x.ts:2  too long  6 lines']);
    expect(overlong(commentBlocksOf('x.ts', Array.from({ length: 6 }, (_, i) => `// word ${i}`).join('\n')))).toEqual(['x.ts:1  too long  6 lines']);
  });

  it('a list entry is stale once nothing cites it or the checkout holds it — a file, a code word', () => {
    const cites: Line[] = [...OUT_OF_REPO.keys(), ...EXTERNAL].map((p, i) => ({ file: 'x.ts', line: i + 1, text: `see ${p} and \`${p}\`` }));
    expect(staleEntries(cites, checkoutOf([], new Set()))).toEqual([]);
    expect(staleEntries(cites.map((l) => ({ ...l, file: 'tests/docs/comments.test.ts' })), checkoutOf([], new Set()))).toEqual([...OUT_OF_REPO.keys(), ...EXTERNAL]);
    expect(staleEntries(cites.slice(1), checkoutOf(['src/b.ts'], new Set(['escape_arg'])))).toEqual(['src/a.ts', 'src/b.ts', 'escape_arg']);
  });

  it('(d) a bare review label and a caller phrase are named; a label an id owns is kept', () => {
    expect(reviewLabels('Review round 1: the key; a code review; ADR-free MAJOR-2; every pair a review found; the reviewer\'s cover')).toEqual([
      'Review round 1',
      'code review',
      'MAJOR-2',
      'a review found',
      "the reviewer's",
    ]);
    expect(reviewLabels("the code review's renames; their review round 4; the code-review renamed it; A3 after its review round 1")).toEqual([
      'review round 4',
      'review round 1',
      'code review',
      'code-review',
    ]);
    expect(reviewLabels("T7b's review round 1 records; ADR 0032 NIT-2; A53's code review; D7b, review round 2; round 7's code review; A3's review round 1; LE2's code review")).toEqual([]);
    expect(reviewLabels("XY12's code review; Q9's review round 1")).toEqual(['review round 1', 'code review']);
    expect(callerPhrases('launch is its one writer; the only reader; used by run.ts; Used ONLY by the CLI; called by tap')).toEqual([
      'its one writer',
      'the only reader',
      'used by',
      'Used ONLY by',
      'called by',
    ]);
    expect(callerPhrases('the one place it is read; used to be; a reader of it')).toEqual([]);
  });
});

describe('the comments and test titles of src/, scripts/ and tests/', () => {

  const { files, comments, blocks, titles, codeWords, fixtureWords } = corpus();
  // The guard's own strings are examples, not code.
  const words = new Set(fixtureWords);
  for (const [file, w] of codeWords) if (!GUARD.has(file)) for (const word of w) words.add(word);
  const ctx = checkoutOf(files, words);
  const prose = [...comments, ...titles];

  it('(a) name no path that is not there', () => {
    expect(hits(prose, 'path', (t) => missingPaths(t, ctx))).toEqual([]);
  });

  it('(b) point at no line', () => {
    expect(hits(prose, 'line pointer', linePointers)).toEqual([]);
  });

  it('(c) backtick no name that no code holds', () => {
    expect(hits(prose, 'unknown name', (t) => unknownNames(t, ctx))).toEqual([]);
  });

  it('(d) carry no bare review label and no caller phrase', () => {
    expect([
      ...blockHits(blocks, 'review label', reviewLabelMatches),
      ...hits(titles, 'review label', reviewLabels),
      ...blockHits(blocks, 'caller phrase', callerPhraseMatches),
      ...hits(titles, 'caller phrase', callerPhrases),
    ]).toEqual([]);
  });

  it('(e) run to five lines at most: the story belongs in an ADR', () => {
    expect(overlong(blocks)).toEqual([]);
  });

  it('every OUT_OF_REPO and EXTERNAL_NAMES entry is still needed: cited, and not in this repo', () => {
    expect(staleEntries(prose, ctx)).toEqual([]);
  });
});
