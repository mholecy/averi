import { chooserSheet } from '../../../src/adapters/android-chooser.js';
import { parseUiautomatorXml } from '../../../src/adapters/android-tree-dialect.js';
import { everyNode, labelOf, rectCentre, type DrawnOverStrip, type Point, type Rect, type UiNode } from '../../../src/adapters/types.js';
import {
  adbLine,
  checkHand,
  defaultHand,
  entryText,
  focusedChooserOf,
  HAND_PREFIX,
  handlersIn,
  handlersUnread,
  LAB_PACKAGE,
  lastChosenOf,
  leaksOf,
  preferredIn,
  preferredUnread,
  unflaggedOf,
  type FocusedChooser,
  type HandBase,
  type LabEntry,
  type PreferredRead,
} from '../chooser-readers.js';
export {
  adbLine,
  checkHand,
  defaultHand,
  HAND_PREFIX,
  LAB_PACKAGE,
  lastChosenOf,
  leaksOf,
  PREFERRED_ARGV,
  unflaggedOf,
  type HandBase,
  type LabEntry,
  type PreferredRead,
} from '../chooser-readers.js';
import type { CallResult } from './bounded.js';
import { shellQuote } from './shell.js';
import { exitText, failedCall, firstLineOf, messageOf, nameInLine, verdictLine, type Verdict } from './words.js';

/**
 * The focus is judged by chooser-readers.ts#focusedChooserOf, never by src's `chooserInFocus`: a check must not judge
 * with the code under test (docs/adr/0020).
 */

export const CHECK_LABEL = 'D55 check';
export const CLEANUP_LABEL = 'D55 cleanup';
export const ROLE_HOLDERS_ARGV = ['cmd', 'role', 'get-role-holders', 'android.app.role.BROWSER'] as const;
export const CLIPBOARD_ARGV = ['cmd', 'clipboard', 'help'] as const;
export const CENTRE_SLACK_PX = 2;

export function preferredOf(r: CallResult): PreferredRead {
  return failedCall(r) ? preferredUnread(exitText(r)) : preferredIn(r.out);
}

export interface AcceptedEntry {
  authority: string;
  component: RegExp;
  why: string;
}
export const acceptedOf = (e: LabEntry, accepted: readonly AcceptedEntry[]): AcceptedEntry | undefined =>
  accepted.find((a) => a.authority === e.authority && a.component.test(e.component));

export type FocusRead = FocusedChooser;

export const chooserOf = (f: FocusRead): string | undefined => (f.state === 'read' ? f.chooser : undefined);

/** Fail closed: the read's grep exits 1 when nothing matched. */
export function focusOf(r: CallResult): FocusRead {
  return failedCall(r) ? { state: 'unread', why: `the focus read: ${exitText(r)}` } : focusedChooserOf(r.out);
}

export const CHECK_EXIT = { clean: 0, leak: 1, unproven: 3, chooser: 4, accepted: 5, lastChosen: 6 } as const;
export type CheckExit = (typeof CHECK_EXIT)[keyof typeof CHECK_EXIT];

export function checkExit(focus: FocusRead, preferred: PreferredRead, accepted: readonly AcceptedEntry[]): CheckExit {
  if (preferred.state === 'read' && leaksOf(preferred).length > 0) return CHECK_EXIT.leak;
  if (chooserOf(focus) !== undefined) return CHECK_EXIT.chooser;
  if (focus.state === 'unread' || preferred.state === 'unread' || unflaggedOf(preferred).length > 0) return CHECK_EXIT.unproven;
  const last = lastChosenOf(preferred);
  if (last.length === 0) return CHECK_EXIT.clean;
  return last.every((e) => acceptedOf(e, accepted) !== undefined) ? CHECK_EXIT.accepted : CHECK_EXIT.lastChosen;
}

export interface CheckOutcome {
  word: Verdict;
  proven: boolean;
  words(why: string): string;
  hand(b: HandBase): string[];
}
const said = (why: string): string => why;
const none = (): string[] => [];
export const CHECK_OUTCOME: Readonly<Record<CheckExit, CheckOutcome>> = {
  0: { word: 'OK', proven: true, words: said, hand: none },
  5: { word: 'OK', proven: true, words: said, hand: none },
  6: {
    word: 'WARN',
    proven: true,
    words: (why) => `a last-chosen entry not accepted (mAlways=false: no default; no reinstall clears it, so none is tried — no RESTORE): ${why}`,
    hand: none,
  },
  1: { word: 'FAIL', proven: false, words: (why) => `a lab default (mAlways=true) is set — "Always" is never tapped, so it predates the batch or is a defect: ${why}`, hand: (b) => [defaultHand(b)] },
  3: { word: 'ERROR', proven: false, words: (why) => `the preferred activities or the focus not proven clean: ${why}`, hand: (b) => [checkHand(b.serial)] },
  4: { word: 'ERROR', proven: false, words: (why) => `the chooser is still in front after BACK and HOME: ${why}`, hand: (b) => [checkHand(b.serial)] },
};
export const checkWordOf = (exit: CheckExit): Verdict => CHECK_OUTCOME[exit].word;

const focusText = (f: FocusRead): string =>
  f.state === 'unread' ? `chooser unread (${f.why})` : f.chooser === undefined ? 'chooser no' : `chooser yes (${f.chooser})`;

export function checkWhy(focus: FocusRead, preferred: PreferredRead, accepted: readonly AcceptedEntry[]): string {
  if (preferred.state === 'unread') return `${focusText(focus)}; preferred unread (${preferred.why})`;
  const last = lastChosenOf(preferred);
  const ok = last.filter((e) => acceptedOf(e, accepted) !== undefined).length;
  const unflagged = unflaggedOf(preferred).length;
  const counts = `defaults ${leaksOf(preferred).length}, last-chosen ${last.length}${last.length > 0 ? `, accepted ${ok}` : ''}${unflagged > 0 ? `, no mAlways ${unflagged}` : ''}`;
  const first = preferred.lab.length > 0 ? `; first: ${entryText(preferred.lab[0])}` : '';
  const users = `${preferred.users} user${preferred.users === 1 ? '' : 's'}`;
  return `${focusText(focus)}; preferred read (${users}); lab entries ${preferred.lab.length} (${counts})${first}`;
}

export const checkLine = (focus: FocusRead, preferred: PreferredRead, accepted: readonly AcceptedEntry[]): string =>
  verdictLine(CHECK_LABEL, checkWordOf(checkExit(focus, preferred, accepted)), checkWhy(focus, preferred, accepted));

export type ShellRead = { state: 'read'; text: string } | { state: 'unread'; why: string };

/**
 * API 33: `cmd role` says `Unknown command: get-role-holders` (exit 255), `cmd clipboard help` `No shell command
 * implementation.` (exit 0).
 */
const NO_SUCH_COMMAND = /^(?:Unknown command\b.*|No shell command implementation\.)$/m;

export function shellReadOf(r: CallResult): ShellRead {
  if (failedCall(r)) return { state: 'unread', why: exitText(r) };
  const said = NO_SUCH_COMMAND.exec(`${r.out}\n${r.err}`.replace(/\r/g, ''));
  if (said !== null) return { state: 'unread', why: `the device has no such command: ${said[0]}` };
  return { state: 'read', text: r.out.replace(/[\r\n]+$/, '') };
}

export type ReadCompared = { outcome: 'unchanged'; text: string } | { outcome: 'changed'; before: string; after: string } | { outcome: 'unread'; why: string };

export function compareReads(before: ShellRead, after: ShellRead): ReadCompared {
  if (before.state === 'read' && after.state === 'read') {
    return before.text === after.text ? { outcome: 'unchanged', text: before.text } : { outcome: 'changed', before: before.text, after: after.text };
  }
  const why = [before.state === 'unread' ? `before: ${before.why}` : '', after.state === 'unread' ? `after: ${after.why}` : ''].filter((w) => w !== '');
  return { outcome: 'unread', why: why.join('; ') };
}

export function comparedLine(label: string, c: ReadCompared): string {
  if (c.outcome === 'unchanged') return verdictLine(label, 'OK', `unchanged (${JSON.stringify(c.text)})`);
  if (c.outcome === 'changed') return verdictLine(label, 'ERROR', `CHANGED: ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`);
  return verdictLine(label, 'WARN', `not compared: ${c.why}`);
}

export function handlersOf(r: CallResult): number | { why: string } {
  return failedCall(r) ? handlersUnread(exitText(r)) : handlersIn(r.out);
}

export function unreachableOf(getState: CallResult): string | undefined {
  if (failedCall(getState)) return `adb get-state: ${exitText(getState)}`;
  const state = getState.out.trim();
  return state === 'device' ? undefined : `adb get-state: ${nameInLine(state)}, not device`;
}

export type Installed = { state: 'installed'; path: string } | { state: 'missing' } | { state: 'unknown'; why: string };

/** Ask only once `adb get-state` said `device`: an unreachable device is never `missing`. */
export function installedOf(pmPath: CallResult): Installed {
  if (pmPath.timedOut) return { state: 'unknown', why: `pm path: ${exitText(pmPath)}` };
  if (pmPath.code === 1 && `${pmPath.out}${pmPath.err}`.trim() === '') return { state: 'missing' };
  if (failedCall(pmPath)) return { state: 'unknown', why: `pm path: ${exitText(pmPath)}` };
  const path = /^package:(\S+)/m.exec(pmPath.out)?.[1];
  return path === undefined ? { state: 'unknown', why: 'pm path: exit 0 but no package: line' } : { state: 'installed', path };
}

/** Bounds as dumped: the tap is judged raw. */
export const NOT_JUDGED: DrawnOverStrip = () => () => false;

export interface RawAttrs {
  resourceId: string | undefined;
  text: string | undefined;
  contentDesc: string | undefined;
  /** As dumped; an absent one is never taken as enabled. */
  enabled: string | undefined;
}

export interface Dump {
  root: UiNode;
  attrs(n: UiNode): RawAttrs;
}

/** Not entity-decoded: neither a resource id nor the word "always" holds a character uiautomator escapes. */
const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** uiautomator appends a status line after the XML. */
export function treeOf(raw: string): Dump | { why: string } {
  const end = raw.lastIndexOf('>');
  if (end === -1) return { why: `no XML in the dump: ${firstLineOf(raw)}` };
  const xml = raw.slice(0, end + 1);
  let root: UiNode;
  try {
    root = parseUiautomatorXml(xml, NOT_JUDGED);
  } catch (e) {
    return { why: `the dump did not parse: ${firstLineOf(messageOf(e))}` };
  }
  const nodes = [...everyNode(root)];
  // Quote-aware: a `>` inside a quoted value ends no tag.
  const tags = [...xml.matchAll(/<node\b(?:[^>"]|"[^"]*")*>/g)].map((m) => m[0]);
  if (tags.length !== nodes.length) return { why: `the dump's ${tags.length} node tags are not the parsed tree's ${nodes.length} nodes` };
  // src keeps the last segment of a resource-id, none for an empty or missing one.
  const ids = tags.map((t) => attrOf(t, 'resource-id') ?? '');
  const firstMismatch = nodes.findIndex((n, i) => (ids[i].split('/').pop() || null) !== n.identifier);
  if (firstMismatch !== -1) {
    const at = firstMismatch;
    return { why: `the dump's tags and src's tree disagree at node ${at}: tag resource-id ${JSON.stringify(ids[at])}, tree identifier ${JSON.stringify(nodes[at].identifier)}` };
  }
  const byNode = new Map(nodes.map((n, i) => [n, { resourceId: ids[i], text: attrOf(tags[i], 'text'), contentDesc: attrOf(tags[i], 'content-desc'), enabled: attrOf(tags[i], 'enabled') }]));
  return { root, attrs: (n) => byNode.get(n)! };
}

type IsAbove = (a: UiNode, n: UiNode) => boolean;
function aboveIn(root: UiNode): IsAbove {
  const parent = new Map<UiNode, UiNode>();
  for (const n of everyNode(root)) for (const c of n.children) parent.set(c, n);
  return (a, n) => {
    for (let p = parent.get(n); p !== undefined; p = parent.get(p)) if (p === a) return true;
    return false;
  };
}

/**
 * Each field on its own: src's label shows content-desc before text, and so would hide a text "Always" behind another
 * content-desc.
 */
const ALWAYS_WORD = /\balways\b/i;
// `String`: a missing field reads "undefined", which matches neither.
export const isAlways = (a: RawAttrs): boolean => /(?:^|\/)button_always$/.test(String(a.resourceId)) || ALWAYS_WORD.test(String(a.text)) || ALWAYS_WORD.test(String(a.contentDesc));

/** Half-open: a rect's far edge is the next node's first pixel. */
const contains = (r: Rect, p: Point): boolean => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const rectText = (r: Rect): string => `[${r.x},${r.y} ${r.width}x${r.height}]`;
const pointText = (p: Point): string => `(${p.x}, ${p.y})`;

function nodeText(n: UiNode): string {
  const label = labelOf(n);
  if (n.identifier === null) return label === undefined ? n.role : JSON.stringify(label);
  return label === undefined ? n.identifier : `${n.identifier} ${JSON.stringify(label)}`;
}

export type TapTarget = { row: string } | { row: number } | 'once';
export type TapRefusal = 'no-target' | 'not-unique' | 'no-sheet' | 'always' | 'disabled' | 'enabled-unshown' | 'outside' | 'off-centre' | 'other-node';
export type SafeTap = { ok: true; point: Point; why: string } | { ok: false; refusal: TapRefusal; why: string };

const refused = (refusal: TapRefusal, why: string): SafeTap => ({ ok: false, refusal, why });

function targetOf(nodes: readonly UiNode[], target: TapTarget): { node: UiNode; name: string } | SafeTap {
  if (target === 'once') {
    const once = nodes.filter((n) => n.identifier === 'button_once');
    if (once.length !== 1) return refused(once.length === 0 ? 'no-target' : 'not-unique', `${once.length} nodes with id button_once (need exactly 1)`);
    return { node: once[0], name: `button_once (${JSON.stringify(once[0].label)})` };
  }
  const lists = nodes.filter((n) => n.identifier === 'resolver_list');
  if (lists.length > 1) return refused('not-unique', `${lists.length} resolver_list nodes (need exactly 1)`);
  const rows = lists.length === 1 ? lists[0].children : [];
  const labelsOf = (row: UiNode): string[] => [...everyNode(row)].filter((n) => n.identifier === 'text1' || n.identifier === 'text2').flatMap((n) => labelOf(n) ?? []);
  const named = (i: number): { node: UiNode; name: string } => ({ node: rows[i], name: `row ${i + 1} (${labelsOf(rows[i]).map((l) => JSON.stringify(l)).join(', ')})` });
  if (typeof target.row === 'number') {
    const n = target.row;
    return Number.isInteger(n) && n >= 1 && n <= rows.length ? named(n - 1) : refused('no-target', `no row ${n} in resolver_list (${rows.length} rows)`);
  }
  const label = target.row;
  const hits = rows.flatMap((r, i) => (labelsOf(r).includes(label) ? [i] : []));
  if (hits.length === 0) return refused('no-target', `no row says ${JSON.stringify(label)}`);
  if (hits.length > 1) return refused('not-unique', `${hits.length} rows say ${JSON.stringify(label)} (need exactly 1)`);
  return named(hits[0]);
}

/**
 * src's tree carries no `clickable`, and the chooser's rows are not clickable either (the list takes the click), so any
 * other node at the point refuses the tap.
 */
export function safeTap(dump: Dump, target: TapTarget, at?: Point): SafeTap {
  const tree = dump.root;
  // src's identifier too: a tag read wrong cannot hide an id src read.
  const isAlwaysNode = (n: UiNode): boolean => n.identifier === 'button_always' || isAlways(dump.attrs(n));
  const all = [...everyNode(tree)];
  const found = targetOf(all, target);
  if ('ok' in found) return found;
  const { node, name } = found;
  if (chooserSheet(tree) === undefined) return refused('no-sheet', "the tree is not the chooser's fresh sheet (android-chooser.ts#chooserSheet reads none)");
  if ([...everyNode(node)].some(isAlwaysNode)) return refused('always', `${name} reads as "Always"`);
  if (node.disabled === true) return refused('disabled', `${name} is disabled`);
  if (dump.attrs(node).enabled !== 'true') return refused('enabled-unshown', `${name}: the dump does not say it is enabled`);
  const centre = rectCentre(node.rect);
  const point = at ?? centre;
  if (!contains(node.rect, point)) return refused('outside', `the point ${pointText(point)} is outside ${name} ${rectText(node.rect)}`);
  if (Math.abs(point.x - centre.x) > CENTRE_SLACK_PX || Math.abs(point.y - centre.y) > CENTRE_SLACK_PX) {
    return refused('off-centre', `the point ${pointText(point)} is not ${name}'s centre ${pointText(centre)} within ${CENTRE_SLACK_PX} px`);
  }
  const always = all.find((n) => isAlwaysNode(n) && overlaps(n.rect, node.rect));
  if (always !== undefined) {
    return refused('always', contains(always.rect, point) ? `the point ${pointText(point)} is inside "Always" (${nodeText(always)})` : `${name} overlaps "Always" (${nodeText(always)})`);
  }
  const isAbove = aboveIn(tree);
  const other = all.find((n) => n !== node && contains(n.rect, point) && !isAbove(node, n) && !isAbove(n, node));
  if (other !== undefined) return refused('other-node', `the point ${pointText(point)} lands on ${nodeText(other)}, not ${name}`);
  return { ok: true, point, why: `${name} at ${pointText(point)}` };
}

/** Built from parts as tests/helpers/path-hygiene.ts's rules are: its scan refuses such a path written out here. */
const slash = '/';
const DEVICE_PATHS = ['/data/', '/sdcard', '/storage/', `${slash}Users${slash}`, '/private/', `${slash}tmp${slash}`, 'emulator-'];

export function sanitizeFixture(text: string, serial: string): { ok: boolean; hits: string[] } {
  const hits = [...DEVICE_PATHS, serial].filter((p) => p !== '' && text.includes(p));
  return { ok: hits.length === 0, hits: [...new Set(hits)] };
}

export const unknownInstallHand = (b: HandBase): string =>
  `${HAND_PREFIX}whether the lab is installed is unknown (interrupted during its reinstall, adb unreachable): once adb ` +
  `answers, ${adbLine(b.serial, ['get-state'])} (device), then ${adbLine(b.serial, ['shell', 'pm', 'path', LAB_PACKAGE])}; if it ` +
  `prints nothing, ${adbLine(b.serial, ['install', b.apk])}; then: ${b.then}`;

export const missingHand = (b: HandBase): string => `${HAND_PREFIX}the lab APK is NOT installed: ${adbLine(b.serial, ['install', b.apk])}; then: ${b.then}`;

export const cellsHand = (b: HandBase, catalog: string, why: string): string =>
  `${HAND_PREFIX}the installed lab not proven the pulled APK (${why}): ${adbLine(b.serial, ['shell', 'pm', 'path', LAB_PACKAGE])}, ` +
  `${adbLine(b.serial, ['pull'])} <that path> <a file>, unzip -p <that file> assets/cells.json must equal ${shellQuote(catalog)}; if not, ` +
  `${adbLine(b.serial, ['uninstall', LAB_PACKAGE])} && ${adbLine(b.serial, ['install', b.apk])}; then: ${b.then}`;

/** A `--restore` with no state file does nothing, so the line names the probe's `--state` run. */
export const stateFileHand = (b: HandBase, stateFile: string, why: string, stateCommand?: string): string =>
  `${HAND_PREFIX}no reinstall was done: the probe's state file ${shellQuote(stateFile)} was not marked dirty (${why}); run ` +
  `${stateCommand ?? "the probe's --state"} first, then clear the default by hand: ${adbLine(b.serial, ['uninstall', LAB_PACKAGE])} && ${adbLine(b.serial, ['install', b.apk])}`;

export const stateHand = (command: string): string => `${HAND_PREFIX}the lab's state not put back: ${command}`;
