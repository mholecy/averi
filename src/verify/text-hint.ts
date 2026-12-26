import { everyNode, type UiNode } from '../adapters/types.js';
import { escapeRegExp } from '../util/regex.js';
import { printedText } from '../ui-tree/masked-value.js';
import { listedText, type TextPolicy } from '../ui-tree/node-words.js';
import { namePairs, readingDifference, type RecognizerDifference } from './ocr-fold.js';
import { normalizeText } from './text-parity.js';

/**
 * Narrow on purpose: the hint recommends an unanchored match, which for "9.99" on "$9.99" would turn a true failure
 * into a pass.
 */
const SEPARATOR = /[\s,;:|/·–—-]/u;

function occursAsSegment(haystack: string, needle: string): boolean {
  for (let from = 0; ; ) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = at === 0 ? undefined : haystack[at - 1];
    const afterAt = at + needle.length;
    const after = afterAt >= haystack.length ? undefined : haystack[afterAt];
    if (
      (before === undefined || SEPARATOR.test(before)) &&
      (after === undefined || SEPARATOR.test(after))
    ) {
      return true;
    }
    from = at + 1;
  }
}

export function textHint(expected: string, scope: { subject: UiNode[] } | { tree: UiNode }): string | undefined {
  const [candidates, policy]: [UiNode[], TextPolicy] = 'subject' in scope ? [scope.subject, 'subject'] : [[...everyNode(scope.tree)], 'own-text'];
  return containsTextHint(candidates, expected, policy) ?? foldedTextHint(candidates, expected);
}

function containsTextHint(candidates: UiNode[], expected: string, policy: TextPolicy): string | undefined {
  if (expected === '') return undefined;
  const hits: { node: UiNode; field: 'label' | 'value'; text: string }[] = [];
  for (const node of candidates) {
    for (const field of ['label', 'value'] as const) {
      // Matched as printed, named as read: `listedText` says a masked reading by its length.
      const text = node[field];
      const printed = printedText(node, text);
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

function foldedTextHint(candidates: UiNode[], expected: string): string | undefined {
  const hits: { node: UiNode; field: 'label' | 'value'; text: string; difference: RecognizerDifference }[] = [];
  for (const node of candidates) {
    for (const field of ['label', 'value'] as const) {
      const text = printedText(node, node[field]);
      if (text === null) continue;
      const difference = readingDifference(normalizeText(text), normalizeText(expected));
      if (difference === undefined) continue;
      hits.push({ node, field, text, difference });
      break;
    }
  }
  if (hits.length === 0) return undefined;
  const pairs = [
    ...new Set(hits.flatMap(({ difference }) => namePairs(difference.pairs.map(([node, want]) => [want, node] as const)).split(', '))),
  ];
  // The selector compares whitespace exactly, so such a difference must be said too.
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
