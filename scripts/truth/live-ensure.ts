import { DEFAULT_ENSURE_TIMEOUT_MS } from '../../src/flow/engine.js';
import type { LiveVerdict } from './live-visibility.js';
import type { Source } from './live-forms.js';
import { short } from './live-forms.js';
import { bareEntry, heldStill, isError, replyKind } from './replies.js';
import type { HeldSpec, LabState } from './schema.js';

/** The held line's rounding and the app's timestamps. */
export const EPS_S = 0.05;
/** The default poll interval of src/flow/engine.ts. */
export const POLL_S = 0.5;
/** Upper bounds with room: idb reads in ~150 ms, WDA in 35–90 ms, uiautomator in ~2.3 s. */
export const READ_S: Record<Source, number> = { idb: 0.5, wda: 0.5, uiautomator: 3 };
/** Upper bounds with room: an idb or WDA tap takes ~185 ms, adb's longer. */
export const TAP_S: Record<Source, number> = { idb: 0.5, wda: 0.5, uiautomator: 1 };
/** A read in flight, a poll and a read to see Welcome; a read and a tap to tap Continue. */
export const heldSlackS = (source: Source) => POLL_S + 3 * READ_S[source] + TAP_S[source];

export const ENSURE_WINDOW_S = DEFAULT_ENSURE_TIMEOUT_MS / 1000;

const phaseAt = (s: LabState, phase: string) => s.events.find((e) => e.kind === 'phase' && e.tag === phase)?.at;
const continueAt = (s: LabState) => s.events.find((e) => e.kind === 'tap' && e.tag === 'continue')?.at;
const secs = (n: number) => `${n.toFixed(2)} s`;

interface Reached {
  kind: LiveVerdict['kind'];
  afterWelcome: number;
  afterBare: number;
  held: ReturnType<typeof heldStill>;
}

function reached(s: LabState, reply: string, spec: HeldSpec): LiveVerdict | Reached {
  const kind = replyKind(reply);
  const home = phaseAt(s, 'home') !== undefined;
  const welcome = phaseAt(s, 'welcome');
  const tap = continueAt(s);
  const bare = phaseAt(s, 'bare');
  // The app's fault only when it was read after its Welcome was due: a sooner read is averi failing fast, averi's to
  // answer for.
  const unconfigured = phaseAt(s, 'unconfigured') !== undefined;
  const dueS = (spec.bareMs + (spec.spinnerMs ?? 0)) / 1000;
  const overdue = welcome === undefined && bare !== undefined && s.readAt !== undefined && s.readAt - bare >= dueS;
  if (unconfigured || overdue) {
    const cause = unconfigured ? 'it logged `unconfigured`: its cell has no held phases' : `no welcome phase ${secs(s.readAt! - bare!)} after the bare phase, ${dueS} s due`;
    return { outcome: 'SKIP', kind, why: `the lab app never left the bare phase — rebuild/reinstall the lab app with the current catalog (${cause})` };
  }
  if (!home) {
    const shown = welcome === undefined ? 'no welcome phase logged' : tap === undefined ? 'Continue never tapped' : 'Continue tapped, no home phase';
    return isError(reply) ? { outcome: 'LOUD', cls: 'not-reached', kind, why: `Home not reached (${shown}), and averi said so: ${short(reply)}` } : { outcome: 'MISMATCH', cls: 'ensure-claim', kind, why: `averi did not fail — Home not reached (${shown}): ${short(reply)}` };
  }
  if (isError(reply)) return { outcome: 'MISMATCH', cls: 'failed-holds', kind, why: `the app shows Home, but averi failed: ${short(reply)}` };
  if (welcome === undefined || tap === undefined) return { outcome: 'MISMATCH', cls: 'ensure-claim', kind, why: `Home without ${welcome === undefined ? 'a welcome phase' : 'a Continue tap'} logged: ${short(reply)}` };
  if (bare === undefined) return { outcome: 'SKIP', kind, why: 'the app logged no bare phase: the case never set up (an old lab app?) — nothing to judge' };
  if (!bareEntry(reply)) return { outcome: 'MISMATCH', cls: 'entry-not-bare', kind, why: `the reply has no bare entry probe line — no second look was earned on a screen bare for ${secs(welcome - bare)}: ${short(reply)}` };
  return { kind, afterWelcome: tap - welcome, afterBare: tap - bare, held: heldStill(reply) };
}

export const judgeHeldNo =
  (spec: HeldSpec) =>
  (s: LabState, [reply]: string[], source: Source, _launched: LabState): LiveVerdict => {
    const r = reached(s, reply, spec);
    if ('outcome' in r) return r;
    const { kind, afterWelcome, afterBare, held } = r;
    if (held === undefined) {
      return afterBare >= ENSURE_WINDOW_S - EPS_S ?
          { outcome: 'MISMATCH', cls: 'held-late', kind, why: `no held line, Continue tapped ${secs(afterBare)} after the bare phase: the look ran its whole ${ENSURE_WINDOW_S} s window` }
        : { outcome: 'MISMATCH', cls: 'held-unsaid', kind, why: `Continue tapped ${secs(afterWelcome)} after Welcome, but the reply has no held line: ${short(reply)}` };
    }
    if (afterWelcome < held.heldS - EPS_S) {
      return { outcome: 'MISMATCH', cls: 'held-early', kind, why: `Continue tapped ${secs(afterWelcome)} after Welcome, though the screen held ${held.heldS} s: the hold began before Welcome — on what came before it` };
    }
    const limit = held.heldS + heldSlackS(source);
    if (afterWelcome > limit) return { outcome: 'MISMATCH', cls: 'held-late', kind, why: `Continue tapped ${secs(afterWelcome)} after Welcome, past the ${secs(limit)} a ${held.heldS} s hold allows under ${source}` };
    return { outcome: 'ok', kind, why: `Continue tapped ${secs(afterWelcome)} after Welcome; held ${held.heldS} s, then ${held.flow}` };
  };

export const judgeFullWindow =
  (spec: HeldSpec) =>
  (s: LabState, [reply]: string[], _source: Source, _launched: LabState): LiveVerdict => {
    const r = reached(s, reply, spec);
    if ('outcome' in r) return r;
    const { kind, afterWelcome, afterBare, held } = r;
    if (held !== undefined) return { outcome: 'MISMATCH', cls: 'held-said', kind, why: `a wipe lies ahead, yet the hold ended the look (held ${held.heldS} s, then ${held.flow}); Continue tapped ${secs(afterWelcome)} after Welcome` };
    if (afterBare < ENSURE_WINDOW_S - EPS_S) return { outcome: 'MISMATCH', cls: 'window-cut', kind, why: `a wipe lies ahead, yet Continue was tapped ${secs(afterBare)} after the bare phase — under the ${ENSURE_WINDOW_S} s window` };
    return { outcome: 'ok', kind, why: `the full window: Continue tapped ${secs(afterBare)} after the bare phase (${secs(afterWelcome)} after Welcome), no held line` };
  };
