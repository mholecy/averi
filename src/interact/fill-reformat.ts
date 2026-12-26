import { isPoint, type Point, type Reformat } from './fill-facts.js';

/** A space, a no-break and a narrow no-break space. */
const SPACES = new Set([' ', '\u00A0', '\u202F']);
export const SEPARATORS: ReadonlySet<string> = new Set([...SPACES, '.', ',', '-', '/']);
const ALNUM = /^[\p{L}\p{N}]$/u;
const DIGIT = /\d/;
const LETTER = /^\p{L}$/u;
const DIGITS = /^\d+$/;

/**
 * Tight on purpose: a wrong pass is worse than a false mismatch (the rules: ADR 0034). `typing` is the whole typing
 * where `expected` is only a prefix of it.
 */
export function reformatOf(observed: string, expected: string, typing: string = expected): Reformat | undefined {
  // Code points: an astral letter is one character, not two UTF-16 units.
  const expectedChars = [...expected];
  const typingChars = [...typing];
  // A code (an IBAN, a card number) is the one typing whose letters a field may split; in prose that is autocorrect.
  const code = typingChars.some((c) => DIGIT.test(c)) && !typingChars.some((c) => SPACES.has(c));
  const walked = walkWhole(observed, expectedChars);
  if (walked === undefined) return undefined;
  const { tokens, respaced } = walked;
  const chars = [...observed];
  const added = new Set(chars.filter((_, k) => tokens[k] === -1));
  if (added.size > 1) return undefined;
  const sep = [...added][0];
  const groups: number[] = [0];
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k] !== -1) {
      groups[groups.length - 1]++;
      continue;
    }
    const typedAlnum = (t: number | undefined) => t !== undefined && t !== -1 && ALNUM.test(expectedChars[t]);
    if (!typedAlnum(tokens[k - 1]) || !typedAlnum(tokens[k + 1])) return undefined;
    const letter = (t: number) => LETTER.test(expectedChars[t]);
    if (!code && letter(tokens[k - 1]) && letter(tokens[k + 1])) return undefined;
    groups.push(0);
  }
  const singles = groups.map((n, k) => (n < 2 ? k : -1)).filter((k) => k !== -1);
  const atAnEnd = (k: number) => k === 0 || k === groups.length - 1;
  if (singles.length > 1 || (singles.length === 1 && !atAnEnd(singles[0]))) return undefined;
  const kind = markKind(sep, { chars, tokens, groups, typing });
  if (kind === undefined) return undefined;
  const count = groups.length - 1;
  if (count + respaced === 0) return undefined;
  return { added: count, respaced, ...(kind === 'thousands' && { point: sep as Point }) };
}

function markKind(
  sep: string | undefined,
  r: { chars: string[]; tokens: number[]; groups: readonly number[]; typing: string },
): 'none' | 'thousands' | 'grouping' | undefined {
  if (!isPoint(sep)) return 'none';
  if (thousands(r.chars, r.tokens, r.typing, sep)) return 'thousands';
  return digitGrouping(r.groups, r.typing) ? 'grouping' : undefined;
}

/** In `tokens` -1 is an added separator, else the expected character's index. */
function walk(observed: string, expectedChars: readonly string[]): { tokens: number[]; matched: number; respaced: number } | undefined {
  const tokens: number[] = [];
  let j = 0;
  let respaced = 0;
  for (const c of observed) {
    const next = expectedChars[j];
    if (c === next) tokens.push(j++);
    else if (next !== undefined && SPACES.has(c) && SPACES.has(next)) {
      tokens.push(j++);
      respaced++;
    } else if (SEPARATORS.has(c)) tokens.push(-1);
    else return undefined;
  }
  return { tokens, matched: j, respaced };
}

/** Answers for what `reformatOf` passes too: ask only of a reading that did not land. */
export function separatedOf(observed: string, expected: string): number | undefined {
  const walked = walkWhole(observed, [...expected]);
  if (walked === undefined) return undefined;
  const added = walked.tokens.filter((t) => t === -1).length;
  return added > 0 ? added : undefined;
}

function walkWhole(observed: string, expectedChars: readonly string[]): ReturnType<typeof walk> {
  const walked = walk(observed, expectedChars);
  return walked !== undefined && walked.matched === expectedChars.length ? walked : undefined;
}

function thousands(chars: string[], tokens: number[], typing: string, point: string): boolean {
  if (typing.includes(point)) return false;
  const marks = tokens.flatMap((t, k) => (t === -1 ? [k] : []));
  let start = marks[0] - 1;
  while (start >= 0 && DIGIT.test(chars[start])) start--;
  // Digits after a typed point are a fraction (`0,12.345`), which has no thousands.
  if (start >= 0 && isPoint(chars[start])) return false;
  const lead = chars.slice(start + 1, marks[0]).join('');
  if (!DIGITS.test(lead) || lead.length > 3 || lead === '0') return false;
  for (let n = 0; n < marks.length; n++) {
    const end = n + 1 < marks.length ? marks[n + 1] : marks[n] + 4;
    const run = chars.slice(marks[n] + 1, end).join('');
    if (run.length !== 3 || !DIGITS.test(run)) return false;
    if (n + 1 === marks.length && chars[end] !== undefined && DIGIT.test(chars[end])) return false;
  }
  return true;
}

/** One number holds at most one decimal point, so two added marks are none. */
function digitGrouping(groups: readonly number[], typing: string): boolean {
  return DIGITS.test(typing) && groups.slice(1, -1).some((n) => n !== 3);
}

export const maskTemplate = (text: string): boolean => text.includes('_') && [...text].every((c) => c === '_' || SEPARATORS.has(c));

export const skeleton = (text: string): string => [...text].filter((c) => ALNUM.test(c)).join('');

export function prefixOf(held: string, whole: string): { prefix: string; reformatted?: Reformat } | undefined {
  if (held.length < whole.length && whole.startsWith(held)) return { prefix: held };
  const wholeChars = [...whole];
  const walked = walk(held, wholeChars);
  if (walked === undefined || walked.matched >= wholeChars.length) return undefined;
  const prefix = wholeChars.slice(0, walked.matched).join('');
  // An eager field adds its mark once a group is complete (`SK31 1200 `): judged with the next typed character after it
  // (ADR 0034).
  const mark = walked.tokens.at(-1) === -1 ? [...held].at(-1) : undefined;
  const next = mark !== undefined && !holdsMark(wholeChars, mark) ? wholeChars[walked.matched] : '';
  const reformatted = reformatOf(held + next, prefix + next, whole);
  return reformatted === undefined ? undefined : { prefix, reformatted };
}

const holdsMark = (typing: readonly string[], mark: string): boolean =>
  typing.some((c) => c === mark || (SPACES.has(c) && SPACES.has(mark)));
