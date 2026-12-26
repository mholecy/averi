import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { type DeviceAdapter, PersistentReadError, type UiNode } from '../../src/adapters/types.js';
import { IDB_SETTLE_CADENCE_MS } from '../../src/adapters/ios-tree-source.js';
import { resolveSettled } from '../../src/interact/resolve.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// Not sleep-recorder.ts: its setTimeout(0) per sleep costs ~30 s over this corpus.
vi.mock('../../src/util/sleep.js', () => ({
  sleep: async (ms: number): Promise<void> => {
    vi.advanceTimersByTime(ms);
  },
}));

interface Trial {
  motion: 'M1a' | 'M1b' | 'M2';
  cell: string;
  trial: number;
  trigger: [number, number];
  appMoved: boolean | null;
  reads: [number, number][];
  rects: Record<string, string>;
}
const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/d35-b11-settle.json', import.meta.url), 'utf8')) as {
  windowMs: number;
  trials: Trial[];
};

function classesOf(t: Trial): Record<string, number>[] {
  const out = t.reads.map((): Record<string, number> => ({}));
  for (const [id, s] of Object.entries(t.rects)) {
    const tokens = s.match(/\(\d+\)|[-.+]/g) ?? [];
    expect(tokens.join(''), `${t.motion}#${t.trial} ${id}: a token per read`).toBe(s);
    expect(tokens.length, `${t.motion}#${t.trial} ${id}: a token per read`).toBe(t.reads.length);
    let next = 0;
    let cur: number | undefined;
    tokens.forEach((c, k) => {
      if (c === '-') cur = undefined;
      else if (c === '+') cur = next++;
      else if (c !== '.') cur = Number(c.slice(1, -1));
      if (cur !== undefined) out[k][id] = cur;
    });
  }
  return out;
}

/** X vanishing later is not wrong: this is a motion corpus. */
const settledWrong = (classes: Record<string, number>[], id: string, k: number): boolean =>
  classes.slice(k + 1).some((c) => c[id] !== undefined && c[id] !== classes[k][id]);

const parseId = (id: string): { kind: 'identifier' | 'label'; text: string } =>
  id.startsWith('label:') ? { kind: 'label', text: id.slice('label:'.length) } : { kind: 'identifier', text: id };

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

class WindowEnded extends PersistentReadError {}

type SettleAdapter = Pick<DeviceAdapter, 'uiTree' | 'focusedWindow' | 'keyboard' | 'keyboardAdvice' | 'settleCadenceMs'>;

function tracedAdapter(t: Trial, trees: UiNode[]): SettleAdapter {
  let shift = Math.trunc(t.reads[0][0]) - performance.now();
  return {
    settleCadenceMs: IDB_SETTLE_CADENCE_MS,
    uiTree: async () => {
      const at = performance.now() + shift;
      const k = t.reads.findIndex(([start]) => start >= at);
      if (k === -1) throw new WindowEnded('the recorded window ended');
      const [start, end] = t.reads[k];
      shift += start - at;
      vi.advanceTimersByTime(Math.trunc(end - start));
      return trees[k];
    },
  };
}

interface Pass {
  settles: Record<Trial['motion'], number>;
  wrong: string[];
}

async function replay(opts: { pollMs?: number }): Promise<Pass> {
  const pass: Pass = { settles: { M1a: 0, M1b: 0, M2: 0 }, wrong: [] };
  for (const t of FIXTURE.trials) {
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
      useVirtualTime();
      try {
        const settled = await resolveSettled(tracedAdapter(t, trees), selectorOf(id), {
          ambiguous: 'refuse',
          ...(opts.pollMs !== undefined && { pollMs: opts.pollMs }),
        });
        const k = readOf.get(settled.tree);
        if (k === undefined) throw new Error('the settle returned a tree the trace never served');
        pass.settles[t.motion]++;
        if (settledWrong(classes, id, k)) pass.wrong.push(`${t.motion}#${t.trial} ${id} @${k}`);
      } catch (e) {
        if (!(e instanceof WindowEnded)) throw e;
      } finally {
        vi.useRealTimers();
      }
    }
  }
  return pass;
}

describe('T5: batch-11 B2 settle corpus through production resolveSettled (ADR 0040)', () => {
  it('the fixture is the batch: 60 trials, 20 per motion, 8569 reads, each first read as the trigger ends', () => {
    const per = { M1a: 0, M1b: 0, M2: 0 };
    for (const t of FIXTURE.trials) per[t.motion]++;
    expect(per).toEqual({ M1a: 20, M1b: 20, M2: 20 });
    expect(FIXTURE.trials.reduce((n, t) => n + t.reads.length, 0)).toBe(8569);
    expect(FIXTURE.trials.filter((t) => t.reads[0][0] < t.trigger[1]).map((t) => `${t.motion}#${t.trial}`)).toEqual([]);
  });

  it('at the idb fact (300, no pollMs): 0 wrong settles in 160 (M1a 0, M1b 100, M2 60)', async () => {
    const pass = await replay({});
    expect(pass).toEqual({ settles: { M1a: 0, M1b: 100, M2: 60 }, wrong: [] });
  });

  it('sensitivity — at pollMs 100 the carousel settles wrong once, in its late deceleration (M2#14, C)', async () => {
    const pass = await replay({ pollMs: 100 });
    expect(pass).toEqual({ settles: { M1a: 245, M1b: 100, M2: 60 }, wrong: ['M2#14 lab.carousel-in-list.C @20'] });
  });
});
