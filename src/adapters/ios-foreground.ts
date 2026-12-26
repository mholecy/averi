import { IdbEmptyTreeError, type ApplicationLabel } from './ios-tree-source.js';
import type { IosTreeSourceKind } from './ios-node.js';
import { namesApp, titleAsksToOpen } from './ios-system-alert.js';
import { FOREGROUND_WAIT_MS, type AppHolder, type SystemAlert } from './types.js';
import { monotonicNow } from '../util/clock.js';
import { errorAfterHeadline, errorHeadline } from '../util/error-message.js';
import { formatSeconds } from '../util/duration.js';
import { sleep } from '../util/sleep.js';

/**
 * `simctl launch` returns before the app is in front, and for a second or more both tree sources can still read the
 * previous app's whole tree. The wait never fails a launch, and says so when it could not check.
 * docs/bugs/2026-10-09-ios-launch-app-reads-previous-apps-tree.md
 */

/** Keeps a fast-failing read (idb's empty tree) from becoming a hot loop. */
export const FOREGROUND_POLL_MS = 200;

/** The longest the previous app's tree was measured outlasting a launch. Quoted in a note, never waited for. */
const STALE_TREE_MEASURED_MS = 4_500;

/** Advice in the note only, never waited for. The one stale window measured was over by about 15 s. */
const LOCALIZED_REREAD_MS = 20_000;

export interface ForegroundCheck {
  bundleId: string;
  label(): Promise<ApplicationLabel>;
  source: IosTreeSourceKind;
  /** Never empty: throws when they could not be read. */
  names(): Promise<readonly string[]>;
  /** Only among the apps the caller already knows: no device call. */
  ownerOf(label: string): string | undefined;
  link?: string;
  alert?: () => Promise<SystemAlert | undefined>;
}

export async function awaitForeground(check: ForegroundCheck): Promise<AppHolder> {
  const end = await poll(check);
  const app = check.bundleId;
  switch (end.kind) {
    case 'matched':
      return { holder: 'none' };
    case 'alert':
      return { holder: 'alert', alert: { ...end.alert, asksForApp: namesApp(end.alert.title, end.names) } };
    case 'declined':
      return { holder: 'unknown', wait: 'not-asked', app };
    case 'saw':
      return { holder: 'unknown', wait: 'saw', app, detail: end.note, ...(end.springBoardTree === true && { springBoardTree: true }) };
    case 'unchecked':
      return { holder: 'unknown', wait: 'unchecked', app, detail: end.note, ...(end.readAdvice !== undefined && { readAdvice: end.readAdvice }) };
  }
}

type WaitEnd =
  | { kind: 'matched' }
  | { kind: 'declined' }
  | AlertEnd
  | { kind: 'saw'; note: string; springBoardTree?: boolean }
  | { kind: 'unchecked'; note: string; readAdvice?: string };
type AlertEnd = { kind: 'alert'; alert: SystemAlert; names: readonly string[] };

const after = (check: ForegroundCheck): string =>
  check.link === undefined ? `launching ${check.bundleId}` : `opening ${check.link} in ${check.bundleId}`;

async function poll(check: ForegroundCheck): Promise<WaitEnd> {
  let deadline = monotonicNow() + FOREGROUND_WAIT_MS;
  let names: readonly string[] | undefined;
  let stale: string | undefined;
  let staleBundle: string | undefined;
  let unlabelled = false;
  for (;;) {
    let read: ApplicationLabel | undefined;
    try {
      read = await check.label();
    } catch (e) {
      // idb's empty tree is the launch's own transient: read on.
      if (!(e instanceof IdbEmptyTreeError)) return unchecked(check, errorHeadline(e), e instanceof Error ? errorAfterHeadline(e) : undefined);
    }
    if (read !== undefined) {
      if (read.kind === 'declined') return { kind: 'declined' };
      if (read.kind === 'bundle') {
        // WDA reports the canonical bundle id, so an exact, case-sensitive match is right.
        if (read.bundleId === check.bundleId) return { kind: 'matched' };
        staleBundle = read.bundleId;
      } else if (read.kind === 'unlabelled') {
        // Not a stop: idb's launch transient may come unlabelled, and stopping would cost a cold launch its wait.
        unlabelled = true;
      } else {
        if (names === undefined) {
          const asked = monotonicNow();
          try {
            names = await check.names();
          } catch (e) {
            // The English alert title is recognised without the app's names.
            const alert = idbAlert(read, []);
            return alert === undefined ? unchecked(check, errorHeadline(e)) : { kind: 'alert', alert, names: [] };
          }
          // A slow name lookup is added to the window, not taken from it.
          deadline += monotonicNow() - asked;
        }
        if (names.includes(read.label)) return { kind: 'matched' };
        const alert = idbAlert(read, names);
        if (alert !== undefined) return { kind: 'alert', alert, names };
        stale = read.label;
      }
    }
    // No read may start at or after the deadline.
    if (monotonicNow() + FOREGROUND_POLL_MS >= deadline) {
      const alert = staleBundle === SPRINGBOARD_BUNDLE ? await alertAtBound(check) : undefined;
      if (alert !== undefined) return alert;
      if (staleBundle !== undefined) return { kind: 'saw', note: stillReads(check, staleBundle) };
      if (stale !== undefined) return { kind: 'saw', note: notInFront(check, stale, names ?? []), springBoardTree: isSpringBoard(stale) };
      if (unlabelled) {
        return unchecked(check, `${WORDS[check.source].unlabelled} for the ${formatSeconds(FOREGROUND_WAIT_MS)} averi waited`);
      }
      return { kind: 'unchecked', note: emptyThroughout(check) };
    }
    await sleep(FOREGROUND_POLL_MS);
  }
}

/** A launch asks no names: the alert may belong to something earlier, and its title is not judged. */
async function alertAtBound(check: ForegroundCheck): Promise<AlertEnd | undefined> {
  if (check.alert === undefined) return undefined;
  const alert = await check.alert().catch(() => undefined);
  if (alert === undefined) return undefined;
  const names = check.link === undefined ? [] : await check.names().catch((): readonly string[] => []);
  return { kind: 'alert', alert, names };
}

function idbAlert(read: Extract<ApplicationLabel, { kind: 'label' }>, names: readonly string[]): SystemAlert | undefined {
  const { candidate } = read;
  return candidate !== undefined && titleAsksToOpen(candidate.title, names) ? candidate : undefined;
}

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(' or ');

const isSpringBoard = (label: string): boolean => label.trim() === '';

const whose = (label: string) =>
  isSpringBoard(label) ? "SpringBoard's (the home screen or the launch animation)" : `the app labelled "${label}"`;

function notInFront(check: ForegroundCheck, label: string, names: readonly string[]): string {
  const { bundleId } = check;
  const owner = check.ownerOf(label);
  const head =
    `${formatSeconds(FOREGROUND_WAIT_MS)} after ${after(check)}${names.length > 0 ? ` (${quoted(names)})` : ''}, ` +
    `the UI tree was still ${whose(label)} — iOS can hand idb the previous app's tree for a second or more after an app ` +
    'switch, so a read now may judge the wrong app (an absent check passes on it). ';
  if (isSpringBoard(label)) {
    // SpringBoard is never the app under a localized name.
    return `${head}${READ_AGAIN[0].toUpperCase()}${READ_AGAIN.slice(1)}`;
  }
  if (owner !== undefined) {
    return (
      head +
      `"${label}" is the name of ${owner}, which averi launched, opened a link to or checked the liveness of ` +
      `earlier, not of ${bundleId}: the tree is still that app's, even if the screenshot already shows ${bundleId} ` +
      `(it switches before idb's tree does) — read again before trusting what the tree says`
    );
  }
  return (
    head +
    `Treat the tree as the previous app's until a read is labelled ${names.length > 0 ? quoted(names) : `with one of ${bundleId}'s names`}: after an app switch idb was measured ` +
    `serving the previous app's tree for ${formatSeconds(STALE_TREE_MEASURED_MS)} and more. ` +
    `Only if a read ${formatSeconds(LOCALIZED_REREAD_MS)} or more after the launch is still labelled "${label}" ` +
    `while the screenshot shows ${bundleId} is that label its on-screen name (a localized display name its Info.plist does ` +
    "not carry), and this note can be ignored. The screenshot alone cannot tell them apart: it shows the launched app " +
    "before idb's tree does"
  );
}

/** Never "compare with screenshot": it shows the launched app before either source's tree does. */
const READ_AGAIN = 'read again before trusting a read (the screenshot switches before the tree)';

const WORDS: Record<IosTreeSourceKind, { lag: string; unlabelled: string }> = {
  idb: { lag: "iOS can hand idb the previous app's tree", unlabelled: "the tree's Application element had no label, or there was none," },
  wda: { lag: 'WebDriverAgent can still read the previous app', unlabelled: "WebDriverAgent's active app carried no bundle id" },
};

function emptyThroughout(check: ForegroundCheck): string {
  return (
    `idb's tree stayed empty for the ${formatSeconds(FOREGROUND_WAIT_MS)} averi waited after ${after(check)}, ` +
    `so which app is in front was not checked — ${READ_AGAIN}`
  );
}

function unchecked(check: ForegroundCheck, why: string, readAdvice?: string): WaitEnd {
  const note = `could not check that ${check.bundleId} is in front (${why}) — for a moment after an app switch ${WORDS[check.source].lag}; ${READ_AGAIN}`;
  return { kind: 'unchecked', note, readAdvice };
}

const SPRINGBOARD_BUNDLE = 'com.apple.springboard';

/** No localized-name branch: a bundle id is exact, so another one is another app. */
function stillReads(check: ForegroundCheck, other: string): string {
  const app =
    other === SPRINGBOARD_BUNDLE ? 'SpringBoard (the home screen, the launch animation or a system alert)' : other;
  return (
    `${formatSeconds(FOREGROUND_WAIT_MS)} after ${after(check)}, WebDriverAgent still read ${app} as the active app — ` +
    "a ui_snapshot now reads that app's tree, on which an absent check passes. Read again; if it repeats, take a screenshot"
  );
}
