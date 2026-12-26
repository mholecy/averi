import { PersistentReadError, type DeviceAdapter, type UiNode } from '../../src/adapters/types.js';
import { resolveSettled } from '../../src/interact/resolve.js';
import { driveBothClocks, SLEEP_OWNER } from '../differential/clock.js';
import { censoredAt, classesOf, movedId, wrongSettle, type CadencePass, type Trial } from './a41.js';

/**
 * The caller's `pollMs` wins over the adapter's cadence (docs/adr/0040), so no product default is touched. A read asked
 * for at trace time T is the first recorded read starting at or after T.
 */

export interface ReplayClock {
  now(): number;
  set(ms: number): void;
}

class WindowEnded extends PersistentReadError {}

const parseId = (id: string): { kind: 'identifier' | 'label'; text: string } =>
  id.startsWith('label:') ? { kind: 'label', text: id.slice('label:'.length) } : { kind: 'identifier', text: id };

/** The class as a rect: equal iff the device's rects were equal, and every rect has area. */
const leaf = (id: string, cls: number): UiNode => {
  const { kind, text } = parseId(id);
  const rect = { x: cls, y: 0, width: 1, height: 1 };
  return kind === 'label'
    ? { role: 'text', label: text, identifier: null, value: null, rect, children: [] }
    : { role: 'other', label: null, identifier: text, value: null, rect, children: [] };
};

const selectorOf = (id: string): string => {
  const { kind, text } = parseId(id);
  return kind === 'label' ? `text:"${text}"` : `id:${text}`;
};

type SettleAdapter = Pick<DeviceAdapter, 'uiTree' | 'focusedWindow' | 'keyboard' | 'keyboardAdvice' | 'settleCadenceMs'>;

function tracedAdapter(t: Trial, trees: readonly UiNode[], clock: ReplayClock): SettleAdapter {
  let shift = 0; // trace time − clock
  return {
    uiTree: async () => {
      const at = clock.now() + shift;
      const k = t.reads.findIndex(([start]) => start >= at);
      if (k === -1) throw new WindowEnded('the recorded window ended');
      const [start, end] = t.reads[k];
      shift += start - at;
      clock.set(clock.now() + (end - start));
      return trees[k];
    },
  };
}

export async function replaySettles(trials: readonly Trial[], o: { pollMs: number }, clock: ReplayClock): Promise<CadencePass> {
  const pass: CadencePass = { pollMs: o.pollMs, settles: Object.fromEntries(trials.map((t) => [t.motion, 0])), wrong: [], moving: 0, censored: 0, judged: 0, wrongJudged: 0 };
  for (const t of trials) {
    const classes = classesOf(t);
    const trees = classes.map(
      (c): UiNode => ({
        role: 'container',
        label: null,
        identifier: null,
        value: null,
        rect: { x: 0, y: 0, width: 402, height: 874 },
        children: Object.entries(c).map(([id, cls]) => leaf(id, cls)),
      }),
    );
    const readOf = new Map(trees.map((tree, k) => [tree, k]));
    for (const id of Object.keys(t.rects).sort()) {
      clock.set(t.reads[0][0]);
      try {
        const settled = await resolveSettled(tracedAdapter(t, trees, clock), selectorOf(id), { ambiguous: 'refuse', pollMs: o.pollMs });
        const k = readOf.get(settled.tree);
        if (k === undefined) throw new Error('the settle returned a tree the trace never served');
        const [moved, censored, wrong] = [movedId(classes, id), censoredAt(t.reads, k), wrongSettle(classes, id, k)];
        pass.settles[t.motion]++;
        if (moved) pass.moving++;
        if (censored) pass.censored++;
        if (moved && !censored) pass.judged++;
        if (wrong) pass.wrong.push(`${t.motion}#${t.trial} ${id} @${k}`);
        if (wrong && moved && !censored) pass.wrongJudged++;
      } catch (e) {
        if (!(e instanceof WindowEnded)) throw e;
      }
    }
  }
  return pass;
}

export function installReplayClock(): ReplayClock & { uninstall(): void } {
  const realSetTimeout = globalThis.setTimeout;
  let clock = 0;
  const fake = function (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) {
    // Frame 0 is the message, 1 this function, 2 the caller.
    const caller = (new Error().stack ?? '').split('\n')[2] ?? '';
    if (!SLEEP_OWNER.test(caller)) return realSetTimeout(fn, ms, ...args);
    clock = Math.trunc(clock + Math.max(0, ms ?? 0));
    return setImmediate(() => fn(...args));
  };
  globalThis.setTimeout = fake as unknown as typeof setTimeout;
  const restoreClocks = driveBothClocks(() => clock, 0);
  return {
    now: () => clock,
    set: (ms) => void (clock = Math.trunc(ms)),
    uninstall() {
      globalThis.setTimeout = realSetTimeout;
      restoreClocks();
    },
  };
}
