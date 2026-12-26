import { CallCancelledError } from '../../src/util/cancellation.js';
import { describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { boundReads } from '../helpers/terminal-read.js';
import { PersistentReadError, type UiNode } from '../../src/adapters/types.js';
import { RegexTimeoutError } from '../../src/util/user-regex.js';
import {
  Undecided,
  type HandedRead,
  pollTimeoutMessage,
  pollTree,
  SETTLE_FLOOR_MS,
  readErrorLine,
  readTreeOrThrow,
  readTreeOrMiss,
} from '../../src/ui-tree/read-tree.js';

const tree: UiNode = {
  role: 'container',
  label: null,
  identifier: null,
  value: null,
  rect: { x: 0, y: 0, width: 10, height: 10 },
  children: [],
};

describe('readTreeOrMiss', () => {
  it('throws a refused read of a cancelled call: it is no miss to poll past', async () => {
    const refused = new CallCancelledError();
    await expect(readTreeOrMiss({ uiTree: () => Promise.reject(refused) })).rejects.toBe(refused);
  });

  it('returns the tree and no error on a successful read', async () => {
    const read = await readTreeOrMiss({ uiTree: async () => tree });
    expect(read.tree).toBe(tree);
    expect(read.error).toBeUndefined();
  });

  it('reports a failed read as a value, preserving the message', async () => {
    const read = await readTreeOrMiss({
      uiTree: async () => {
        throw new Error('null root node returned by UiTestAutomationBridge');
      },
    });
    expect(read.tree).toBeUndefined();
    expect(read.error?.message).toMatch(/null root node/);
  });

  it('wraps a non-Error rejection so callers can always read .message', async () => {
    const read = await readTreeOrMiss({
      uiTree: async () => {
        throw 'adb: device offline';
      },
    });
    expect(read.error).toBeInstanceOf(Error);
    expect(read.error?.message).toBe('adb: device offline');
  });

  it('leaves error unset on success so callers self-clear', async () => {
    let fail = true;
    const adapter = {
      uiTree: async () => {
        if (fail) throw new Error('transient');
        return tree;
      },
    };
    const first = await readTreeOrMiss(adapter);
    fail = false;
    const second = await readTreeOrMiss(adapter);
    expect(first.error).toBeDefined();
    expect('error' in second && second.error !== undefined).toBe(false);
  });
});

class WedgedForTest extends PersistentReadError {}

describe('the read seam throws a failure no wait cures', () => {
  const wedged = new WedgedForTest('the accessibility service is wedged until a reboot');
  const wedgedDevice = {
    uiTree: async (): Promise<UiNode> => {
      throw wedged;
    },
  };

  it('readTreeOrMiss: a healing failure is a miss; a PersistentReadError is thrown as the same instance', async () => {
    const miss = await readTreeOrMiss({
      uiTree: async () => {
        throw new Error('null root node');
      },
    });
    expect(miss.error?.message).toBe('null root node');
    await expect(readTreeOrMiss(wedgedDevice)).rejects.toBe(wedged);
  });

  it('readTreeOrThrow: a healing failure is thrown as wrap(e); a PersistentReadError passes through unwrapped, wrap never called', async () => {
    const wrap = vi.fn((e: Error) => new Error(`wrapped: ${e.message}`));
    await expect(
      readTreeOrThrow(
        {
          uiTree: async () => {
            throw new Error('null root node');
          },
        },
        wrap,
      ),
    ).rejects.toThrow('wrapped: null root node');
    expect(wrap).toHaveBeenCalledTimes(1);
    wrap.mockClear();
    await expect(readTreeOrThrow(wedgedDevice, wrap)).rejects.toBe(wedged);
    expect(wrap).not.toHaveBeenCalled();
    await expect(readTreeOrThrow({ uiTree: async () => tree }, wrap)).resolves.toBe(tree);
  });
});

describe('pollTree — the one deadline loop', () => {
  const FAST = { timeoutMs: 60, pollMs: 2 };

  it('returns the predicate\'s value and reads the tree exactly once on a first-round hit', async () => {
    let reads = 0;
    const outcome = await pollTree(
      { uiTree: async () => (reads++, tree) },
      (t) => t.rect.width,
      FAST,
    );
    expect(outcome).toEqual({ timedOut: false, value: 10 });
    expect(reads).toBe(1);
  });

  it('a failed read is a miss that keeps polling, and the deadline reports the LAST read error', async () => {
    let reads = 0;
    const outcome = await pollTree(
      {
        uiTree: async () => {
          throw new Error(`null root node (read ${++reads})`);
        },
      },
      () => true,
      FAST,
    );
    expect(outcome.timedOut).toBe(true);
    expect(reads).toBeGreaterThan(1);
    if (outcome.timedOut) expect(outcome.readError?.message).toBe(`null root node (read ${reads})`);
  });

  it('a PersistentReadError is thrown at once, not polled to the deadline — even after a tree was read', async () => {
    let reads = 0;
    const wedged = new PersistentReadError('wedged until a reboot');
    const poll = pollTree(
      {
        uiTree: boundReads(2, async () => {
          if (reads++ === 0) return tree;
          throw wedged;
        }),
      },
      // Must read the tree: the poisoned one boundReads hands out past its bound ends the poll only when looked at.
      (t) => void t.role,
      { timeoutMs: 60_000, pollMs: 2 },
    );
    await expect(poll).rejects.toBe(wedged);
    expect(reads).toBe(2);
  });

  it('a successful read clears an earlier read error — the timeout quotes only a device that is STILL unreadable', async () => {
    let reads = 0;
    const outcome = await pollTree(
      {
        uiTree: async () => {
          if (reads++ === 0) throw new Error('transient');
          return tree;
        },
      },
      () => undefined,
      FAST,
    );
    expect(outcome).toMatchObject({ timedOut: true, readError: undefined });
    if (outcome.timedOut) expect(outcome.treesRead).toBeGreaterThan(0);
  });

  it('timeoutMs 0 is exactly one read and one evaluation, and that one can hit', async () => {
    let reads = 0;
    let evaluations = 0;
    const adapter = { uiTree: async () => (reads++, tree) };
    const hit = await pollTree(adapter, () => (evaluations++, 'yes'), { timeoutMs: 0, pollMs: 2 });
    expect(hit).toEqual({ timedOut: false, value: 'yes' });
    const miss = await pollTree(adapter, () => (evaluations++, undefined), { timeoutMs: 0, pollMs: 2 });
    expect(miss.timedOut).toBe(true);
    expect(reads).toBe(2);
    expect(evaluations).toBe(2);
  });

  it('timeoutMs 0 is one uiTree call, and treesRead says whether that one read a tree', async () => {
    let reads = 0;
    const unreadable = await pollTree(
      {
        uiTree: async () => {
          reads++;
          throw new Error('idb returned an empty accessibility tree');
        },
      },
      () => 'never evaluated',
      { timeoutMs: 0, pollMs: 2 },
    );
    expect(reads).toBe(1);
    expect(unreadable).toMatchObject({ timedOut: true, treesRead: 0 });
    reads = 0;
    const read = await pollTree({ uiTree: async () => (reads++, tree) }, () => undefined, { timeoutMs: 0, pollMs: 2 });
    expect(reads).toBe(1);
    expect(read).toEqual({ timedOut: true, detail: undefined, readError: undefined, treesRead: 1, lastTree: tree });
  });

  it('lastTree is the last tree READ: a failed read after it leaves it standing, beside the read error', async () => {
    const second: UiNode = { ...tree, label: 'second' };
    const script: (UiNode | Error)[] = [tree, second, new Error('transient')];
    let reads = 0;
    const outcome = await pollTree(
      {
        uiTree: async () => {
          const next = script[Math.min(reads++, script.length - 1)];
          if (next instanceof Error) throw next;
          return next;
        },
      },
      () => undefined,
      FAST,
    );
    expect(reads).toBeGreaterThan(3);
    if (!outcome.timedOut) throw new Error('expected a timeout');
    expect(outcome.lastTree).toBe(second);
    expect(outcome.readError?.message).toBe('transient');
  });

  it('treesRead counts only the rounds that READ a tree — a read error after good reads does not reset it, and every failed round adds nothing', async () => {
    let reads = 0;
    const outcome = await pollTree(
      {
        uiTree: async () => {
          const n = reads++;
          if (n === 0 || n === 2) return tree;
          throw new Error('transient');
        },
      },
      () => undefined,
      FAST,
    );
    expect(reads).toBeGreaterThan(3);
    expect(outcome).toMatchObject({ timedOut: true, treesRead: 2 });
    if (outcome.timedOut) expect(outcome.readError?.message).toBe('transient');
  });

  // The deadline is checked after each round, never before a read: tightened, a late element would be missed.
  it('a late round still inside the deadline IS taken: an element appearing at 2 s of 2.5 s is found by a read that ends past it', async () => {
    useVirtualTime();
    try {
      const start = performance.now();
      let reads = 0;
      const adapter = {
        uiTree: async () => {
          const at = performance.now() - start;
          reads += 1;
          vi.advanceTimersByTime(1000);
          return { ...tree, children: at >= 2000 ? [tree] : [] };
        },
      };
      const outcome = await pollTree(adapter, (t) => (t.children.length > 0 ? 'found' : undefined), { timeoutMs: 2500, pollMs: 300 });
      // Reads start at 0, 1150 and 2300: 1 s each, the 150 ms floor between them.
      expect(outcome).toEqual({ timedOut: false, value: 'found' });
      expect(reads).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pause that crosses the deadline still gets one last read', async () => {
    useVirtualTime();
    try {
      let reads = 0;
      const adapter = {
        uiTree: async () => {
          reads += 1;
          vi.advanceTimersByTime(300);
          return tree;
        },
      };
      const outcome = await pollTree(adapter, () => undefined, { timeoutMs: 500, pollMs: 1000 });
      // Read to 300, pause to 1000, one more read to 1300.
      expect(outcome.timedOut).toBe(true);
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a wall clock set back or forward during a poll neither stretches nor cuts its deadline', async () => {
    useVirtualTime();
    try {
      for (const step of [-60_000, 60_000]) {
        let reads = 0;
        const adapter = {
          uiTree: async () => {
            if (reads++ === 0) vi.setSystemTime(Date.now() + step);
            return tree;
          },
        };
        expect(await pollTree(adapter, () => undefined, { timeoutMs: 1000, pollMs: 500 })).toMatchObject({ timedOut: true, treesRead: 3 });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('the predicate\'s own error propagates at once — it is the caller\'s bug, not a miss', async () => {
    let reads = 0;
    await expect(
      pollTree(
        { uiTree: async () => (reads++, tree) },
        () => {
          throw new Error('Unknown state "nope"');
        },
        FAST,
      ),
    ).rejects.toThrow(/Unknown state "nope"/);
    expect(reads).toBe(1);
  });

  describe('the cadence counts the read (ADR 0029)', () => {
    const timedAdapter = (readMs: number) => {
      const starts: number[] = [];
      return {
        starts,
        adapter: {
          uiTree: async () => {
            starts.push(performance.now());
            vi.advanceTimersByTime(readMs);
            return tree;
          },
        },
      };
    };

    it('a read faster than pollMs is followed by the remainder: a 200 ms read under a 500 ms poll sleeps 300', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const start = performance.now();
        const { adapter, starts } = timedAdapter(200);
        const outcome = await pollTree(adapter, () => undefined, { timeoutMs: 1000, pollMs: 500 });
        expect(outcome.timedOut).toBe(true);
        expect(sleeps).toEqual([300, 300]);
        expect(starts.map((t) => t - start)).toEqual([0, 500, 1000]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a read slower than pollMs leaves only the floor: two snapshots are never back to back', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const start = performance.now();
        const { adapter, starts } = timedAdapter(2300);
        const outcome = await pollTree(adapter, () => undefined, { timeoutMs: 5000, pollMs: 500 });
        expect(outcome.timedOut).toBe(true);
        expect(SETTLE_FLOOR_MS).toBe(150);
        expect(sleeps).toEqual([SETTLE_FLOOR_MS, SETTLE_FLOOR_MS]);
        expect(starts.map((t) => t - start)).toEqual([0, 2450, 4900]);
      } finally {
        vi.useRealTimers();
      }
    });

    const forASettle = { floorByRead: true };
    it('where the read itself settles (treeReadSettles), a settle has no floor: a slow read is followed by the next at once', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const start = performance.now();
        const { adapter, starts } = timedAdapter(2300);
        await pollTree({ ...adapter, treeReadSettles: true }, () => undefined, { timeoutMs: 4000, pollMs: 500, ...forASettle });
        expect(sleeps).toEqual([0]);
        expect(starts.map((t) => t - start)).toEqual([0, 2300]);
        resetSleeps();
        const dumped = { tree, startedAt: performance.now() - 2300, endedAt: performance.now() };
        await pollTree({ ...adapter, treeReadSettles: true }, () => undefined, { timeoutMs: 0, pollMs: 500, first: { take: () => dumped }, ...forASettle });
        expect(sleeps).toEqual([0]);
        resetSleeps();
        await pollTree({ ...adapter, treeReadSettles: true }, () => undefined, { timeoutMs: 2400, pollMs: 500 });
        await pollTree(adapter, () => undefined, { timeoutMs: 2400, pollMs: 500, ...forASettle });
        expect(sleeps).toEqual([150, 150]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('where the snapshot was the read\'s end (snapshotEndsRead), a settle pauses the whole cadence after a read of any length', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const { adapter } = timedAdapter(2300);
        const quick = { ...adapter, treeReadSettles: true as const, snapshotEndsRead: () => true };
        await pollTree(quick, () => undefined, { timeoutMs: 4000, pollMs: 500, ...forASettle });
        expect(sleeps).toEqual([500]);
        resetSleeps();
        const handedRead = { tree, startedAt: performance.now() - 2300, endedAt: performance.now() - 100 };
        await pollTree(quick, () => undefined, { timeoutMs: 0, pollMs: 500, first: { take: () => handedRead }, ...forASettle });
        expect(sleeps).toEqual([400]);
        resetSleeps();
        await pollTree(quick, () => undefined, { timeoutMs: 2400, pollMs: 500 });
        expect(sleeps).toEqual([150]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('where the read itself settles, a read that fails fast still waits out the cadence: no hot loop on a device that is gone', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const adapter = {
          treeReadSettles: true as const,
          uiTree: async () => {
            vi.advanceTimersByTime(50);
            throw new Error('device offline');
          },
        };
        await pollTree(adapter, () => undefined, { timeoutMs: 900, pollMs: 500, ...forASettle });
        expect(sleeps).toEqual([450, 450]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a pollMs below the floor is slept whole, never more: the floor never lengthens the caller\'s cadence', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        await pollTree(timedAdapter(0).adapter, () => undefined, { timeoutMs: 200, pollMs: 100 });
        expect(sleeps).toEqual([100, 100]);
        resetSleeps();
        await pollTree(timedAdapter(2300).adapter, () => undefined, { timeoutMs: 5000, pollMs: 100 });
        expect(sleeps).toEqual([100, 100]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a wall clock set BACK during a read never lengthens the pause past pollMs, nor the poll', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        let first = true;
        const adapter = {
          uiTree: async () => {
            if (first) vi.setSystemTime(Date.now() - 1000);
            first = false;
            return tree;
          },
        };
        await pollTree(adapter, () => undefined, { timeoutMs: 100, pollMs: 500 });
        expect(sleeps).toEqual([500]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('accepted residual (R2): an element appearing at 2.5 s of a 3 s budget behind 1 s reads is no longer found by a read the pause pushed late', async () => {
      useVirtualTime();
      try {
        const start = performance.now();
        const starts: number[] = [];
        const adapter = {
          uiTree: async () => {
            const at = performance.now() - start;
            starts.push(at);
            vi.advanceTimersByTime(1000);
            return { ...tree, children: at >= 2500 ? [tree] : [] };
          },
        };
        const outcome = await pollTree(adapter, (t) => (t.children.length > 0 ? 'found' : undefined), { timeoutMs: 3000, pollMs: 300 });
        expect(outcome.timedOut).toBe(true);
        expect(starts).toEqual([0, 1150, 2300]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('only the READ is counted: a predicate that spends its own time (a color or ocr capture) does not shrink the pause', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const { adapter } = timedAdapter(100);
        const outcome = await pollTree(
          adapter,
          () => {
            vi.advanceTimersByTime(1500);
            return undefined;
          },
          { timeoutMs: 3000, pollMs: 500 },
        );
        expect(outcome.timedOut).toBe(true);
        expect(sleeps).toEqual([400]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a failed read is timed like a good one: an error that took 200 ms leaves 300 of a 500 ms poll', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        const outcome = await pollTree(
          {
            uiTree: async () => {
              vi.advanceTimersByTime(200);
              throw new Error('null root node');
            },
          },
          () => undefined,
          { timeoutMs: 600, pollMs: 500 },
        );
        expect(outcome.timedOut).toBe(true);
        expect(sleeps).toEqual([300]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('pollTree — the read observer', () => {
  it('is told of every fresh read before its predicate runs: when it started and ended, and the error of one that failed', async () => {
    useVirtualTime();
    resetSleeps();
    try {
      const t0 = performance.now();
      const log: string[] = [];
      let reads = 0;
      const outcome = await pollTree(
        {
          uiTree: async () => {
            vi.advanceTimersByTime(30);
            if (reads++ === 1) throw new Error('null root node');
            return tree;
          },
        },
        () => (log.push(`predicate @${performance.now() - t0}`), reads === 3 ? 'done' : undefined),
        {
          timeoutMs: 10_000,
          pollMs: 500,
          observer: {
            read: ({ startedAt, endedAt, error }) => log.push(`read ${startedAt - t0}–${endedAt - t0}${error === undefined ? '' : ` ${error.message}`}`),
          },
        },
      );
      expect(outcome).toEqual({ timedOut: false, value: 'done' });
      expect(log).toEqual(['read 0–30', 'predicate @30', 'read 500–530 null root node', 'read 1000–1030', 'predicate @1030']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is never told of a handed-on read — only of the reads this poll took', async () => {
    const told: number[] = [];
    const now = performance.now();
    const outcome = await pollTree({ uiTree: async () => tree }, (_t, round) => (round.handedOn ? undefined : 'fresh'), {
      timeoutMs: 0,
      pollMs: 5,
      first: { take: () => ({ tree, startedAt: now - 100, endedAt: now - 50 }) },
      observer: { read: ({ startedAt }) => told.push(startedAt) },
    });
    expect(outcome).toEqual({ timedOut: false, value: 'fresh' });
    expect(told).toHaveLength(1);
    expect(told[0]).toBeGreaterThanOrEqual(now);
  });

  it('is not told of a read no wait cures: it leaves the poll as it came', async () => {
    const wedged = new PersistentReadError('wedged until a reboot');
    const told: unknown[] = [];
    const poll = pollTree(
      {
        uiTree: async () => {
          throw wedged;
        },
      },
      () => 'never',
      { timeoutMs: 60_000, pollMs: 2, observer: { read: (r) => told.push(r) } },
    );
    await expect(poll).rejects.toBe(wedged);
    expect(told).toEqual([]);
  });
});

describe('pollTree — a handed-on first sample (ADR 0030)', () => {
  const marked = (id: string): UiNode => ({ ...tree, identifier: id });
  const handing = (read: HandedRead | undefined) => {
    let asked = 0;
    return {
      first: {
        take: () => {
          asked++;
          return read;
        },
      },
      asked: () => asked,
    };
  };
  const counting = (t: UiNode = marked('fresh')) => {
    let reads = 0;
    return { adapter: { uiTree: async () => (reads++, t) }, reads: () => reads };
  };

  it('a value on the handed tree ends the poll with no device read', async () => {
    const { adapter, reads } = counting();
    const h = handing({ tree: marked('handed'), startedAt: performance.now(), endedAt: performance.now() });
    const predicate = (t: UiNode) => (t.identifier === 'handed' ? 'yes' : undefined);
    const outcome = await pollTree(adapter, predicate, { timeoutMs: 0, pollMs: 5, first: h.first });
    expect(outcome).toEqual({ timedOut: false, value: 'yes' });
    expect(reads()).toBe(0);
    expect(h.asked()).toBe(1);
  });

  it('a miss on the handed tree never ends the poll', async () => {
    const { adapter, reads } = counting();
    const seen: (string | null)[] = [];
    const h = handing({ tree: marked('handed'), startedAt: performance.now(), endedAt: performance.now() });
    const outcome = await pollTree(
      adapter,
      (t, round) => (seen.push(`${t.identifier}${round.handedOn ? '*' : ''}`), undefined),
      { timeoutMs: 0, pollMs: 5, first: h.first },
    );
    expect(seen).toEqual(['handed*', 'fresh']);
    expect(reads()).toBe(1);
    expect(outcome).toMatchObject({ timedOut: true, treesRead: 1 });
    expect(outcome.timedOut && outcome.lastTree?.identifier).toBe('fresh');
    expect(h.asked()).toBe(1);
  });

  it('an Undecided or a throw on the handed tree leaves nothing in the outcome', async () => {
    const { adapter } = counting();
    const now = performance.now();
    const throwing = () => {
      throw new Error('handed throw');
    };
    for (const handedSays of [() => Undecided, throwing]) {
      const outcome = await pollTree(adapter, (_t, round) => (round.handedOn ? handedSays() : undefined), {
        timeoutMs: 0,
        pollMs: 5,
        first: handing({ tree: marked('handed'), startedAt: now, endedAt: now }).first,
      });
      expect(outcome).toMatchObject({ timedOut: true, treesRead: 1 });
      expect(outcome.timedOut && outcome.undecidedTree).toBeUndefined();
    }
  });

  it('a RegexTimeoutError on the handed tree propagates, with no device read', async () => {
    const { adapter, reads } = counting();
    const now = performance.now();
    const stopped = new RegexTimeoutError('^(?=e)(\\w+\\s?)+$', '', 'eee!');
    const poll = pollTree(adapter, (_t, round) => {
      if (round.handedOn) throw stopped;
      return 'fresh';
    }, { timeoutMs: 0, pollMs: 5, first: handing({ tree: marked('handed'), startedAt: now, endedAt: now }).first });
    await expect(poll).rejects.toBe(stopped);
    expect(reads()).toBe(0);
  });

  it('the fresh read starts as after this poll\'s own previous round', async () => {
    useVirtualTime();
    resetSleeps();
    try {
      const now = performance.now();
      const dumped = handing({ tree, startedAt: now - 2340, endedAt: now - 40 });
      await pollTree(counting().adapter, () => undefined, { timeoutMs: 0, pollMs: 500, first: dumped.first });
      expect(sleeps).toEqual([SETTLE_FLOOR_MS - 40]);
      resetSleeps();
      const described = handing({ tree, startedAt: performance.now() - 150, endedAt: performance.now() - 50 });
      await pollTree(counting().adapter, () => undefined, { timeoutMs: 0, pollMs: 500, first: described.first });
      expect(sleeps).toEqual([350]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('afterHandedMiss `read`: the fresh read follows the missed handed round at once, and later rounds keep the pause', async () => {
    useVirtualTime();
    resetSleeps();
    try {
      const now = performance.now();
      const { adapter, reads } = counting();
      const described = handing({ tree, startedAt: now - 100, endedAt: now });
      await pollTree(adapter, () => undefined, { timeoutMs: 300, pollMs: 500, first: described.first, afterHandedMiss: 'read' });
      expect(reads()).toBe(2);
      expect(sleeps).toEqual([500]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a handed read that ends after now: the pause is its read\'s, never lengthened', async () => {
    useVirtualTime();
    resetSleeps();
    try {
      const now = performance.now();
      const ahead = handing({ tree, startedAt: now + 4900, endedAt: now + 5000 });
      await pollTree(counting().adapter, () => undefined, { timeoutMs: 0, pollMs: 500, first: ahead.first });
      expect(sleeps).toEqual([400]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('nothing handed: the poll is the poll it always was', async () => {
    const { adapter, reads } = counting();
    const outcome = await pollTree(adapter, () => 'yes', { timeoutMs: 0, pollMs: 5, first: handing(undefined).first });
    expect(outcome).toEqual({ timedOut: false, value: 'yes' });
    expect(reads()).toBe(1);
  });
});

describe('pollTimeoutMessage — the thrown timeout\'s shape, shared by the flow engine and interact/', () => {
  it('headline alone when nothing else is known', () => {
    expect(pollTimeoutMessage('element id:"x"', 300)).toBe('Timed out after 300ms waiting for element id:"x"');
  });

  it('the last read error and a caller\'s hint each take one indented parenthesis line beneath the headline', () => {
    expect(pollTimeoutMessage('element id:"x"', 300, new Error('null root node'))).toBe(
      'Timed out after 300ms waiting for element id:"x"\n  (last UI tree read failed: null root node)',
    );
    expect(pollTimeoutMessage('element id:"x"', 300, undefined, ['no tree read contained id:"x"'])).toBe(
      'Timed out after 300ms waiting for element id:"x"\n  (no tree read contained id:"x")',
    );
  });

  it('a multi-line read error keeps its later lines inside the parenthesis, indented under the first', () => {
    expect(pollTimeoutMessage('state s', 300, new Error('idb returned an empty accessibility tree (an empty list)\nCompare with screenshot'))).toBe(
      'Timed out after 300ms waiting for state s\n  (last UI tree read failed: idb returned an empty accessibility tree (an empty list)\n   Compare with screenshot)',
    );
  });

  it('drops the hint when the last read failed — the read error is the whole "why"', () => {
    expect(pollTimeoutMessage('element id:"x"', 300, new Error('null root node'), ['no tree read contained id:"x"'])).toBe(
      'Timed out after 300ms waiting for element id:"x"\n  (last UI tree read failed: null root node)',
    );
  });
});

describe('readErrorLine — a poll timeout\'s read error on one line, read back from pollTimeoutMessage\'s own shape (2026-10-08)', () => {
  it('the parenthesis beneath the headline, as one line', () => {
    expect(readErrorLine(pollTimeoutMessage('element id:"x"', 300, new Error('device offline')))).toBe('(last UI tree read failed: device offline)');
  });

  it('a multi-line read error gives its FIRST line only, the parenthesis closed after it — the cause, never the advice', () => {
    const message = pollTimeoutMessage('state s', 300, new Error('idb returned an empty accessibility tree (an empty list)\nCompare with screenshot'));
    expect(readErrorLine(message)).toBe('(last UI tree read failed: idb returned an empty accessibility tree (an empty list))');
  });

  it('a message with no read error — a bare timeout, a hint, a one-line error — has none', () => {
    expect(readErrorLine(pollTimeoutMessage('element id:"x"', 300))).toBeUndefined();
    expect(readErrorLine(pollTimeoutMessage('element id:"x"', 300, undefined, ['no tree read contained id:"x"']))).toBeUndefined();
    expect(readErrorLine('fill: typed 5 characters but the field shows 4')).toBeUndefined();
  });

  it('only directly beneath the headline: a later line quoting the shape (a trace) is not this message\'s own', () => {
    expect(readErrorLine('Flow f failed\n  trace line\n  (last UI tree read failed: device offline)')).toBeUndefined();
  });

  it('a one-line read error followed by a line of something else keeps its own closing parenthesis, nothing added', () => {
    expect(readErrorLine('Timed out\n  (last UI tree read failed: a)\nsomething else')).toBe('(last UI tree read failed: a)');
  });
});
