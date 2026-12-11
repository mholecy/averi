import { everyNode, type UiNode } from '../adapters/types.js';
import { escapeRegExp } from '../util/regex.js';
import { printedText } from '../ui-tree/masked-value.js';
import { listedText, type TextPolicy } from '../ui-tree/node-words.js';
import { namePairs, readingDifference, type RecognizerDifference } from './ocr-fold.js';
import { normalizeText } from './text-parity.js';

/**
 * Why an exact-text expectation missed when the string is nonetheless ON the
 * screen.
 *
 * Measured 2026-08-26: `{"element":{"text":"1 of 13 selected"}}` passed on
 * Android and failed on iOS — and it was not an app defect. The iOS tile uses
 * `.accessibilityElement(children: .combine)`, so its two `Text`s collapse
 * into ONE node labelled "Select transaction type, 1 of 13 selected"; no node
 * EQUALS the expected string, and both `findBySpec` and the element assert
 * compare for equality. The failure reads as a missing feature until someone
 * dumps the tree, which is the expensive part.
 *
 * `match` (regex, unanchored) is the portable form, so the hint names it.
 *
 * In verify/, not ui-tree/: its user-facing text recommends `match:` —
 * assert-spec vocabulary that the tree layer, which "knows no averi.yaml"
 * (ARCHITECTURE.md §2), has no business speaking.
 */

/**
 * Characters that JOIN clauses in a combined accessibility label — iOS uses
 * ", ", other sources use whitespace or a dash. Deliberately narrow: anything
 * else touching the match means the expected string is a FRAGMENT of a longer
 * token, not one of the parts that got glued together. `"$9.99"` and
 * `"9.99%"` are the cases this excludes, and both matter — recommending an
 * unanchored `match` there would wave a currency or format regression
 * through. A missed hint costs nothing but the status quo; a wrong one
 * converts a failing assert into a passing one.
 */
const SEPARATOR = /[\s,;:|/·–—-]/u;

/**
 * Does `needle` occur in `haystack` as a whole SEGMENT — bounded by
 * punctuation, whitespace, or the ends of the string?
 *
 * This is the entire difference between a useful hint and a confidently wrong
 * one. Plain containment also fires on `"9.99"` inside `"19.99"` — a genuine
 * price bug — where it would blame iOS element combining and then recommend an
 * unanchored `match: "9\.99"` that PASSES against `"19.99"`, converting a
 * correctly failing assert into a wrongly passing one. Combined a11y labels
 * join their children at separators, so the real case always lands on one and
 * the fragment cases (`"19.99"`, `"$9.99"`, `"9.99%"`) never do.
 */
function occursAsSegment(haystack: string, needle: string): boolean {
  for (let from = 0; ; ) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = at === 0 ? undefined : haystack[at - 1];
    const afterAt = at + needle.length;
    const after = afterAt >= haystack.length ? undefined : haystack[afterAt];
    // undefined = the end of the string, which is a boundary by definition.
    if (
      (before === undefined || SEPARATOR.test(before)) &&
      (after === undefined || SEPARATOR.test(after))
    ) {
      return true;
    }
    from = at + 1;
  }
}

/**
 * The hint, or undefined when there is nothing honest to say.
 *
 * Whose nodes it looks at is the caller's scope, and how it names them follows from it (ui-tree/node-words.ts#listedText):
 * the assert's `subject`, the nodes its element spec actually matched when it matched any — so an id-addressed assert
 * cannot be explained by an unrelated node elsewhere on screen — said as the assert's own content line says them (the
 * `subject` policy: quoted, a masked reading by its length and rect); or the whole `tree`, only when the spec found
 * nothing at all, each node given as a list of other nodes gives it (`own-text`: an input's own text by its length
 * and rect). Every node's text is matched as averi prints it (ui-tree/masked-value.ts#printedText, ADR 0043's A189
 * amendment): a masked reading all bullets, so no hint tells what the bullets hide.
 */
export function textHint(expected: string, scope: { subject: UiNode[] } | { tree: UiNode }): string | undefined {
  const [candidates, policy]: [UiNode[], TextPolicy] = 'subject' in scope ? [scope.subject, 'subject'] : [[...everyNode(scope.tree)], 'own-text'];
  return containsTextHint(candidates, expected, policy) ?? foldedTextHint(candidates, expected);
}

/** A node whose text CONTAINS the expected string as a whole segment (a combined label), each said under `policy`. */
function containsTextHint(candidates: UiNode[], expected: string, policy: TextPolicy): string | undefined {
  if (expected === '') return undefined;
  // The field that holds the string is the one named, as foldedTextHint names its own: a labelled field's value is
  // `value=`, never the label beside it.
  const hits: { node: UiNode; field: 'label' | 'value'; text: string }[] = [];
  for (const node of candidates) {
    for (const field of ['label', 'value'] as const) {
      // Matched as printed; named as read, so `listedText` says a masked reading by its length under `subject`.
      const text = node[field];
      const printed = printedText(node, text);
      // Strictly CONTAINS: an exact match is not a hint, it is a pass, and
      // reporting it would describe a failure that cannot have happened.
      if (text === null || printed === null || printed === expected || !occursAsSegment(printed, expected)) continue;
      hits.push({ node, field, text });
      break;
    }
  }
  if (hits.length === 0) return undefined;
  const shown = hits
    .slice(0, 3)
    .map(({ node, field, text }) => `    id=${node.identifier ?? '(none)'} ${field}=${listedText(node, text, policy)}`)
    .join('\n');
  return (
    `no node has this exact text, but ${hits.length} node(s) CONTAIN it as a whole segment:\n${shown}\n` +
    `    (iOS combines a container's children into one accessibility element — ` +
    `use match: ${JSON.stringify(escapeRegExp(expected))} for a cross-platform assert)`
  );
}

/**
 * A node whose text differs from the expected string only in what a text
 * recognizer may read the app's copy as (ocr-fold.ts#readingDifference) — the
 * node is the copy, the expectation the reading: typographic punctuation vs
 * its ASCII look-alike, a letter with or without its diacritics, and one way a
 * letter's measured misreading (`Ľ` as `L'`) or a grouped number's separator
 * read as nothing (`1 234` as `1234`). An expectation copied from an ocr
 * reading, or typed on an ASCII keyboard. Both sides compared whitespace
 * collapsed (`normalizeText`), as the ocr assert compares them, so an app's
 * NBSP separator is a space here too. The tree carries the app's characters
 * exactly, so the assert stays exact and still fails — a `’` → `'` change in
 * the app is a copy change the tree can see; the hint only names the node, so
 * the reader need not dump the tree. It quotes an input's text whatever the
 * scope: a folded hit differs from the expected string only in recognizer
 * readings, which the hint names, so it says nothing the caller did not write —
 * a masked reading compared as printed, all bullets (`textHint`), so never one.
 */
function foldedTextHint(candidates: UiNode[], expected: string): string | undefined {
  const hits: { node: UiNode; field: 'label' | 'value'; text: string; difference: RecognizerDifference }[] = [];
  for (const node of candidates) {
    for (const field of ['label', 'value'] as const) {
      const text = printedText(node, node[field]);
      if (text === null) continue;
      // The node is the app's copy; the expectation is what a reading of it may say.
      const difference = readingDifference(normalizeText(text), normalizeText(expected));
      if (difference === undefined) continue;
      hits.push({ node, field, text, difference });
      break;
    }
  }
  if (hits.length === 0) return undefined;
  // Named expectation first, as the assert names its own side.
  const pairs = [
    ...new Set(hits.flatMap(({ difference }) => namePairs(difference.pairs.map(([node, want]) => [want, node] as const)).split(', '))),
  ];
  // Compared whitespace collapsed, while the selector is exact: a run, NBSP or
  // padding the two do not share — the node's text as written is no such
  // reading of the expectation as written — is said too, or "only" would be false.
  const spaced = hits.some(({ text }) => readingDifference(text, expected) === undefined);
  const named = spaced ? `${pairs.join(', ')}, and in whitespace` : pairs.join(', ');
  const shown = hits
    .slice(0, 3)
    .map(({ node, field, text }) => `    id=${node.identifier ?? '(none)'} ${field}=${JSON.stringify(text)}`)
    .join('\n');
  return (
    `no node has this exact text, but ${hits.length} node(s) differ from it only in ${named}:\n${shown}\n` +
    "    (the tree carries the app's characters exactly, so the assert compares them exactly — " +
    'expect the text as the node has it)'
  );
}
