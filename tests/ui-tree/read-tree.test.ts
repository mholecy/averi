import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { boundReads } from '../helpers/terminal-read.js';
import { PersistentReadError, type UiNode } from '../../src/adapters/types.js';
import {
  Undecided,
  type HandedRead,
  pollTimeoutMessage,
  pollTree,
  SETTLE_FLOOR_MS,
  readErrorLine,
  readTreeOrThrow,
  readTreeOrMiss,
  anotherScreen,
  sameScreen,
  screenChangedUnder,
  screenIdentity,
  sheetDetent,
  showsProgress,
  treeFingerprint,
  type IdentifiedRead,
} from '../../src/ui-tree/read-tree.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseDump, zeroAreaView } from '../helpers/android-dumps.js';

const tree: UiNode = {
  role: 'container',
  label: null,
  identifier: null,
  value: null,
  rect: { x: 0, y: 0, width: 10, height: 10 },
  children: [],
};

describe('readTreeOrMiss', () => {
  it('returns the tree and no error on a successful read', async () => {
    const read = await readTreeOrMiss({ uiTree: async () => tree });
    expect(read.tree).toBe(tree);
    expect(read.error).toBeUndefined();
  });

  // The rule the pollers depend on: a read that throws must come back as a
  // VALUE (so the loop treats it as a miss and keeps waiting) while still
  // carrying the reason (so a genuinely dead device stays diagnosable).
  it('reports a failed read as a value, preserving the message', async () => {
    const read = await readTreeOrMiss({
      uiTree: async () => {
        throw new Error('null root node returned by UiTestAutomationBridge');
      },
    });
    expect(read.tree).toBeUndefined();
    expect(read.error?.message).toMatch(/null root node/);
  });

  // Adapters shell out, and a rejected child process can surface as a string.
  it('wraps a non-Error rejection so callers can always read .message', async () => {
    const read = await readTreeOrMiss({
      uiTree: async () => {
        throw 'adb: device offline';
      },
    });
    expect(read.error).toBeInstanceOf(Error);
    expect(read.error?.message).toBe('adb: device offline');
  });

  // Callers assign both fields each round, so `error` must be absent on
  // success — that is what clears a previous round's error for free.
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

/** A failure no wait cures, as a platform declares one (the idb tree source's IdbNoFrontmostError is the real one). */
class WedgedForTest extends PersistentReadError {}

// The read seam decides both questions once (A1): is this failure a miss, and does any wait cure it? A failure that
// heals comes back as a value (readTreeOrMiss) or wrapped by the caller (readTreeOrThrow); one no wait cures is THROWN, as
// it came, so no reader has to recognise it and rethrow it.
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

  // D21: a read error that no wait cures — idb's wedged accessibility service — ends the poll at once, thrown as it
  // came; polled instead, D20's scroll read it 133 times in 90 s. Even after good reads: it says the device's state,
  // not the screen's, and the next read would say it again. Bounded to the two reads (D38,
  // tests/helpers/terminal-read.ts).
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
      // Never satisfied, but it reads the tree: the bound's poisoned tree must be read to end the poll.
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
      () => undefined, // never satisfied
      FAST,
    );
    expect(outcome).toMatchObject({ timedOut: true, readError: undefined });
    if (outcome.timedOut) expect(outcome.treesRead).toBeGreaterThan(0);
  });

  // The optional-tap finding: a budget shorter than one device read must
  // still get one honest look, and a 0 ms budget is a single probe.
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

  // docs/bugs/2026-10-06-ios-idb-empty-tree-persists-on-pin-screen.md: the
  // ladder refuses a destructive rung when the probe before it never read a
  // tree, and the probe is a 0 ms poll — so its count must be exactly the one
  // read it made, 0 when that read failed.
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
          // read, fail, read, fail, fail, …: two trees in however many rounds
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

  // The loop's deadline rule — checked after each round, never before a
  // read — is pinned here because two tightenings were tried and withdrawn:
  // projecting the previous round's cost (a static element under a 600 ms
  // dump threw after ONE read at 615 ms of a 1500 ms budget; a `wait:`
  // landing at 8.5 s of 10 timed out at 9.6 s) and refusing a round after a
  // pause that crossed the deadline (the same two cases, timed out AT the
  // deadline where the shipped rule found them).
  // A predicate that waits bounds its own wait with the deadline it is
  // handed; the loop keeps the slack a late element is found by.
  it('a late round still inside the deadline IS taken: an element appearing at 2 s of 2.5 s is found by a read that ends past it', async () => {
    useVirtualTime();
    try {
      const start = performance.now();
      let reads = 0;
      const adapter = {
        uiTree: async () => {
          const at = performance.now() - start;
          reads += 1;
          vi.advanceTimersByTime(1000); // a slow dump
          return { ...tree, children: at >= 2000 ? [tree] : [] };
        },
      };
      const outcome = await pollTree(adapter, (t) => (t.children.length > 0 ? 'found' : undefined), { timeoutMs: 2500, pollMs: 300 });
      // Reads at 0, 1150 and 2300 (each 1 s, slower than the 300 ms poll, so only the 150 ms floor between them —
      // pauseAfterRead, ADR 0029): the third starts inside the deadline, ends 800 ms past it, and finds it.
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
      // Read 0→300, pause of the 700 left of the poll →1000 (past the deadline), one more read →1300, then the check ends it.
      expect(outcome.timedOut).toBe(true);
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // A115: the deadline and the cadence are elapsed time, on the monotonic clock (util/clock.ts#monotonicNow). On the wall
  // clock, one set back a minute during a read stretched a 1 s poll by that minute, and one set forward ended it unread.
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
        // Reads at 0, 500 and 1000 of the elapsed clock, then the deadline — whatever the wall clock did.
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

  // docs/adr/0029-poll-cadence-counts-the-read.md: the pause after a round is `pauseAfterRead` of the round's read —
  // the rule, its floor and why are documented there, on ui-tree/read-tree.ts.
  describe('the cadence counts the read (ADR 0029)', () => {
    /** A fake device whose every read costs `readMs` of virtual time, and the starts of its reads. */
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
        // Reads start a whole pollMs apart, not pollMs after the last one ENDED (which was 0, 700, 1400).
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
        const { adapter, starts } = timedAdapter(2300); // one uiautomator dump
        const outcome = await pollTree(adapter, () => undefined, { timeoutMs: 5000, pollMs: 500 });
        expect(outcome.timedOut).toBe(true);
        expect(SETTLE_FLOOR_MS).toBe(150);
        expect(sleeps).toEqual([SETTLE_FLOOR_MS, SETTLE_FLOOR_MS]);
        expect(starts.map((t) => t - start)).toEqual([0, 2450, 4900]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a pollMs below the floor is slept whole, never more: the floor never lengthens the caller\'s cadence', async () => {
      useVirtualTime();
      resetSleeps();
      try {
        await pollTree(timedAdapter(0).adapter, () => undefined, { timeoutMs: 200, pollMs: 100 });
        expect(sleeps).toEqual([100, 100]); // reads at 0, 100, 200 (the deadline)
        resetSleeps();
        await pollTree(timedAdapter(2300).adapter, () => undefined, { timeoutMs: 5000, pollMs: 100 });
        expect(sleeps).toEqual([100, 100]); // reads at 0, 2400, 4800: the 100, not the 150 floor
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
            if (first) vi.setSystemTime(Date.now() - 1000); // on the wall clock, the read "took" −1000 ms
            first = false;
            return tree;
          },
        };
        await pollTree(adapter, () => undefined, { timeoutMs: 100, pollMs: 500 });
        // The read took 0 ms of elapsed time: one pause of pollMs, one more read at 500, past the 100 ms deadline.
        expect(sleeps).toEqual([500]);
      } finally {
        vi.useRealTimers();
      }
    });

    // ADR 0029, R2 — the ACCEPTED RESIDUAL. The deadline is checked after each round; a cadence pausing the whole
    // pollMs would push the last read's start up to pollMs later, past where the denser cadence puts it, and an element
    // appearing at 2.5 s of a 3 s budget behind 1 s reads would be found by the read that pause happened to push to
    // 2.6 s. The reads start at 0, 1150 and 2300; the third ends at 3300, past the deadline, and the poll times out.
    // Neither cadence ever guaranteed finding an element that appears DURING the last read; the cure (always one read
    // starting at or after the deadline) would cost a full read on every timeout, ensure_state's detect probe included.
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
            vi.advanceTimersByTime(1500); // the predicate's settled frame
            return undefined;
          },
          { timeoutMs: 3000, pollMs: 500 },
        );
        expect(outcome.timedOut).toBe(true);
        // Rounds of 100 + 1500 + 400: the pause is pollMs less the read's 100 ms, never less the predicate's 1500.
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

// A31 (ADR 0033 amendment, reopening A7 slice B): what a caller learns of each read beside the predicate — its timing,
// and a failed one, which the predicate never sees — without wrapping the adapter.
describe('pollTree — the read observer', () => {
  it('is told of every fresh read before its predicate runs: when it started and ended, and the error of one that failed', async () => {
    useVirtualTime();
    resetSleeps();
    try {
      const t0 = performance.now(); // a read's span is on the elapsed clock
      const log: string[] = [];
      let reads = 0;
      const outcome = await pollTree(
        {
          uiTree: async () => {
            vi.advanceTimersByTime(30); // each read takes 30 ms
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

  // A 0 ms budget still reads the device once, and the outcome counts that read only.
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
    expect(h.asked()).toBe(1); // asked once, never again on later rounds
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

  // A 2300 ms handed read is followed by the floor, less what has passed since it ended.
  it('the fresh read starts as after this poll\'s own previous round', async () => {
    useVirtualTime();
    resetSleeps();
    try {
      const now = performance.now();
      const dumped = handing({ tree, startedAt: now - 2340, endedAt: now - 40 });
      await pollTree(counting().adapter, () => undefined, { timeoutMs: 0, pollMs: 500, first: dumped.first });
      expect(sleeps).toEqual([SETTLE_FLOOR_MS - 40]);
      resetSleeps();
      // A 100 ms handed read under a 500 ms poll that ended 50 ms ago: 400 − 50.
      const described = handing({ tree, startedAt: performance.now() - 150, endedAt: performance.now() - 50 });
      await pollTree(counting().adapter, () => undefined, { timeoutMs: 0, pollMs: 500, first: described.first });
      expect(sleeps).toEqual([350]);
    } finally {
      vi.useRealTimers();
    }
  });

  // A handed read stamped after now (it ended "5 s from now", a `first` whose span is on another clock than the
  // poll's): nothing has passed, so the pause is the 100 ms read's 400 — not 5 s longer.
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

  // The idb empty-tree error puts its advice on a second line; inside the
  // parenthesis it is indented under the cause, not flush left.
  it('a multi-line read error keeps its later lines inside the parenthesis, indented under the first', () => {
    expect(pollTimeoutMessage('state s', 300, new Error('idb returned an empty accessibility tree (an empty list)\nCompare with screenshot'))).toBe(
      'Timed out after 300ms waiting for state s\n  (last UI tree read failed: idb returned an empty accessibility tree (an empty list)\n   Compare with screenshot)',
    );
  });

  // A hint about what the trees held is dropped when the last read failed —
  // the reads are the story then. Conservative on purpose; the docblock
  // says why.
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

describe('treeFingerprint — the whole tree, as 8 hex digits (2026-10-09)', () => {
  const leaf = (label: string, y: number) => ({ role: 'text', label, identifier: null, value: null, rect: { x: 0, y, width: 10, height: 10 }, children: [] });
  const root = (...children: ReturnType<typeof leaf>[]) => ({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 100, height: 100 }, children });
  it('the same for an unchanged tree read twice; different for a node moved, renamed, added or removed', () => {
    const f = treeFingerprint(root(leaf('a', 0), leaf('b', 10)));
    expect(f).toMatch(/^[0-9a-f]{8}$/);
    expect(treeFingerprint(root(leaf('a', 0), leaf('b', 10)))).toBe(f);
    for (const other of [root(leaf('a', 0), leaf('b', 11)), root(leaf('a', 0), leaf('c', 10)), root(leaf('a', 0)), root(leaf('a', 0), leaf('b', 10), leaf('c', 20))]) {
      expect(treeFingerprint(other)).not.toBe(f);
    }
  });
});

describe('showsProgress — a progress node with area (2026-10-09)', () => {
  const n = (role: string, height: number, children: UiNode[] = []): UiNode => ({ role, label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 80, height }, children });
  it('true for a ProgressBar / Compose indicator anywhere in the tree; false for none, or one with no area', () => {
    expect(showsProgress(n('container', 100, [n('text', 10), n('container', 50, [n('progress', 80)])]))).toBe(true);
    expect(showsProgress(n('container', 100, [n('text', 10)]))).toBe(false);
    expect(showsProgress(n('container', 100, [n('progress', 0)]))).toBe(false);
  });
});

describe('sheetDetent — the detent a sheet\'s grabber reports', () => {
  const grabber = (value: string | null): UiNode => ({ role: 'button', label: 'Sheet Grabber', identifier: null, value, rect: { x: 152, y: 411, width: 98, height: 24 }, children: [] });
  const screen = (...children: UiNode[]): UiNode => ({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 402, height: 874 }, children });

  it('reads the grabber\'s value, the top sheet\'s (the last in tree order) when sheets are stacked, with how many grabbers the tree holds', () => {
    expect(sheetDetent(screen(grabber('Half screen')))).toEqual({ detent: 'Half screen', grabbers: 1 });
    expect(sheetDetent(screen(grabber('Expanded'), screen(grabber('Half screen'))))).toEqual({ detent: 'Half screen', grabbers: 2 });
  });

  it('is undefined with no grabber, or when the top sheet\'s exposes no value — a lower sheet\'s value is not taken for it', () => {
    expect(sheetDetent(screen())).toBeUndefined();
    expect(sheetDetent(screen(grabber(null)))).toBeUndefined();
    expect(sheetDetent(screen(grabber('Expanded'), grabber(null)))).toBeUndefined();
  });
});

// THE SCREEN CHANGED UNDER THE STROKE, asked of two reads directly (ui-tree/read-tree.ts#screenChangedUnder): the lab's
// large sheet as idb lists it (sheet-background.idb.json) and the plain host (open.idb.json), which share no id.
describe('screenChangedUnder — another screen by identity, and nothing the strokes touched down on still listed', () => {
  const TRUTH = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
  const read = (cell: string): IdentifiedRead => {
    const tree = parseIdbDescribeAll(readFileSync(new URL(`${cell}.idb.json`, TRUTH), 'utf8'));
    return { tree, identity: screenIdentity(tree) };
  };
  const node = (role: string, label: string | null, identifier: string | null, rect: UiNode['rect'], children: UiNode[] = []): UiNode => ({ role, label, identifier, value: null, rect, children });
  const screen = { x: 0, y: 0, width: 402, height: 874 };
  const listRead = (from: number): IdentifiedRead => {
    const tree = node('application', 'App', null, screen, [
      node('scrollable', null, null, { x: 0, y: 100, width: 402, height: 700 }, Array.from({ length: 4 }, (_, i) => node('button', null, `row_${from + i}`, { x: 0, y: 100 + 64 * i, width: 402, height: 64 }))),
    ]);
    return { tree, identity: screenIdentity(tree) };
  };

  it("the sheet, then the host, a stroke from (201,175) on idb's screen-sized Application alone: changed, the sheet's id gone", () => {
    expect(screenChangedUnder(read('sheet-background'), read('open'), [{ x: 201, y: 175 }])).toEqual({ touchDowns: [{ x: 201, y: 175 }], gone: ['lab.sheet-background.S'] });
  });

  it("the medium-detent sheet, then the form beneath, a stroke from (201,300) above the sheet: changed — idb's Application is judged against its own 402x874 screen, a frame the stroke cannot have dragged, not against the pixel-scale PopoverDismissRegion at {-402,-874} (geometry.ts#screenOf)", () => {
    expect(screenChangedUnder(read('sheet-medium'), read('form-basic'), [{ x: 201, y: 300 }])).toEqual({ touchDowns: [{ x: 201, y: 300 }], gone: ['PopoverDismissRegion', 'lab.sheet-medium.S'] });
  });

  it('the same two reads with no stroke between them: no change told', () => {
    expect(screenChangedUnder(read('sheet-background'), read('open'), [])).toBeUndefined();
  });

  it('a list that keeps its scroll view at the very same rect while every row id changes: a scroll, not a change', () => {
    expect(screenChangedUnder(listRead(0), listRead(40), [{ x: 201, y: 600 }])).toBeUndefined();
  });
});

// ANOTHER SCREEN ON ANDROID (ui-tree/read-tree.ts#anotherScreen): every uiautomator read lists the decor's
// android:id/content, stripped to `container:content`, on a frame the size of the screen — the lab's two forms as the
// API 33 emulator dumped them share that id and no other. That id is the platform's too, left out as such
// (UiNode.frameworkId), so form-keyboard → form-errors passes on that rule alone; the frame rule stays guarded by the
// synthetic "an id on a small node …" test below and the iOS sheet-medium pins.
describe('anotherScreen on uiautomator reads — the screen frame\'s id is every screen\'s, so it is left out', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const read = (dump: string): IdentifiedRead => {
    const tree = parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'));
    return { tree, identity: screenIdentity(tree) };
  };
  const keyboard = read('form-keyboard');
  const errors = read('form-errors');

  it('form-keyboard, then form-errors: another screen, though both list container:content', () => {
    expect(keyboard.identity.ids.has('container:content') && errors.identity.ids.has('container:content')).toBe(true);
    expect(anotherScreen(keyboard.identity, errors.identity)).toBe(true);
  });

  it('form-keyboard, then the same form with the keyboard put away by back: not another screen, and still the same one', () => {
    const afterBack = read('form-keyboard.after-back');
    expect(anotherScreen(keyboard.identity, afterBack.identity)).toBe(false);
    expect(sameScreen(keyboard.identity, afterBack.identity)).toBe(true);
  });

  it("a stroke from the title 'Transfer details' (540,143), then form-errors: changed, and the sentence quotes the form's ids, not content, which is still listed", () => {
    const change = screenChangedUnder(keyboard, errors, [{ x: 540, y: 143 }]);
    expect(change?.gone).toContain('lab.form-keyboard.reference');
    expect(change?.gone).not.toContain('content');
  });

  it("form-keyboard, then the Views full-screen dialog: another screen — by the dialog's lab id; its `content` (88.5% of the screen, no frame) is android:id/, no id of its own", () => {
    const dialog = read('dialog-views-fullscreen');
    expect(dialog.identity.ids.has('container:content')).toBe(true);
    expect(dialog.identity.ownIds.has('container:content')).toBe(false);
    expect([...dialog.identity.ownIds]).toEqual(['text:title', 'other:lab.dialog-views-fullscreen.S']);
    expect(anotherScreen(keyboard.identity, dialog.identity)).toBe(true);
  });

  const node = (role: string, identifier: string | null, rect: UiNode['rect'], children: UiNode[] = []): UiNode => ({ role, label: null, identifier, value: null, rect, children });
  const screen = { x: 0, y: 0, width: 1080, height: 2220 };
  const small = { x: 0, y: 300, width: 1080, height: 200 };

  it('an id on a small node of the read before and on the screen frame of the read after is left out of the read after alone: another screen', () => {
    const before = node('container', 'root', screen, [node('container', 'X', small), node('container', 'A', small)]);
    const after = node('container', 'X', screen, [node('container', 'B', small)]);
    expect(anotherScreen(screenIdentity(before), screenIdentity(after))).toBe(true);
  });

  it('a screen-sized identified button or text is no frame: its id is its own', () => {
    const tree = node('container', null, screen, [node('button', 'B', screen), node('text', 'T', screen)]);
    expect([...screenIdentity(tree).ownIds]).toEqual(['button:B', 'text:T']);
  });

  it("a sheet S (other) that a stroke on it grows to the whole screen, showing Y: no change told — S is still listed, as the screen's frame now", () => {
    const sheet = { x: 0, y: 1200, width: 1080, height: 1020 };
    const before = node('container', null, screen, [node('other', 'S', sheet)]);
    const after = node('container', null, screen, [node('other', 'S', screen, [node('button', 'Y', { x: 40, y: 300, width: 1000, height: 120 })])]);
    const reads = [before, after].map((tree): IdentifiedRead => ({ tree, identity: screenIdentity(tree) }));
    expect(screenChangedUnder(reads[0], reads[1], [{ x: 540, y: 1250 }])).toBeUndefined();
  });

  it('an id kept under another role (button:X, then text:X): no change told — every id the read before listed is still listed', () => {
    const before = node('container', null, screen, [node('button', 'X', small)]);
    const after = node('container', null, screen, [node('text', 'X', small)]);
    const reads = [before, after].map((tree): IdentifiedRead => ({ tree, identity: screenIdentity(tree) }));
    expect(screenChangedUnder(reads[0], reads[1], [{ x: 540, y: 400 }])).toBeUndefined();
  });
});

// A136 (ADR 0018, the amendment "a framework id names no screen"; residual 22): the screen-change cells
// (Views.kt#swapScreen) as the emulator dumped them — page one, a ScrollView of identified rows, and the `-two` twin,
// the page a drag swaps in, identified as its cell's. The live `changed:` cases (scripts/truth/live-changed.ts) read
// the same pairs, and all three say the change. Each stroke starts where the live run's did, its recorded touch-down
// (docs/truth/live-records/android-changed-a136-1.json; the same in -2 and -3).
describe('screenChangedUnder on the screen-change cells — what their dumps give', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const read = (dump: string): IdentifiedRead => {
    const tree = parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'));
    return { tree, identity: screenIdentity(tree) };
  };
  const pair = (cell: string) => [read(cell), read(`${cell}-two`)] as const;

  it("views-swap, edge to edge, the live stroke from Row 9 (540,1833): changed — the decor's `content` is the whole screen, a frame, and no other id is shared", () => {
    const [one, two] = pair('views-swap');
    expect(anotherScreen(one.identity, two.identity)).toBe(true);
    const change = screenChangedUnder(one, two, [{ x: 540, y: 1833 }]);
    expect(change?.gone).toEqual(expect.arrayContaining(['lab.views-swap.page1', 'lab.views-swap.list', 'lab.views-swap.row9']));
    expect(change?.gone).not.toContain('content');
  });

  it("views-actionbar-swap, under the framework ActionBar, the live stroke from Row 8 (540,1802): changed — the decor's `content` (below the bar), the bar's ids and the system-bar backgrounds are android:id/ ids, none the page's own", () => {
    const [one, two] = pair('views-actionbar-swap');
    expect(['container:action_bar', 'container:action_bar_container', 'container:content', 'other:navigationBarBackground', 'other:statusBarBackground'].every((id) => one.identity.ids.has(id) && two.identity.ids.has(id))).toBe(true);
    expect([...one.identity.ownIds].filter((id) => two.identity.ownIds.has(id))).toEqual([]);
    expect(anotherScreen(one.identity, two.identity)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])?.gone).toEqual([
      'lab.views-actionbar-swap.page1',
      'lab.views-actionbar-swap.list',
      ...Array.from({ length: 10 }, (_, i) => `lab.views-actionbar-swap.row${i + 1}`),
    ]);
  });

  it("views-dialog-swap, a 320x560 dp dialog, the live stroke from Row 7 (540,1607): changed — uiautomator dumps the dialog's window alone, so its `content` fills the dump's screen and is a frame", () => {
    const [one, two] = pair('views-dialog-swap');
    expect(one.tree.rect).toEqual(one.tree.children[0]?.rect);
    expect(one.identity.ids.has('container:content') && !one.identity.ownIds.has('container:content')).toBe(true);
    expect(anotherScreen(one.identity, two.identity)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1607 }])?.gone).toContain('lab.views-dialog-swap.row7');
  });

  // A139 (ADR 0018, the amendment "AppCompat's decor id names no screen"): AppCompat's sub-decor dumps in the app's
  // package, `dev.averi.lab:id/…`; the live strokes from the recorded touch-downs (android-changed-a139-1.json).
  it("views-appcompat-swap, under AppCompat's ActionBar, the live stroke from Row 8 (540,1802): changed — the sub-decor's ids, in the app's package, are none the page's own", () => {
    const [one, two] = pair('views-appcompat-swap');
    const subDecor = ['container:decor_content_parent', 'container:action_bar_container', 'container:action_bar'];
    for (const read of [one, two]) {
      expect(subDecor.filter((id) => read.identity.ids.has(id))).toEqual(subDecor);
      expect(subDecor.filter((id) => read.identity.ownIds.has(id))).toEqual([]);
    }
    expect([...two.identity.ownIds].sort()).toEqual(['text:lab.views-appcompat-swap.goal', 'text:lab.views-appcompat-swap.page2']);
    expect(anotherScreen(one.identity, two.identity)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])?.gone).toEqual([
      'lab.views-appcompat-swap.page1',
      'lab.views-appcompat-swap.list',
      ...Array.from({ length: 10 }, (_, i) => `lab.views-appcompat-swap.row${i + 1}`),
    ]);
  });

  // A141 (ADR 0018, the amendment "a page swapped inside a kept container"): the app's own chrome kept across the swap —
  // its toolbar, the container the page is swapped in (the touch-down's), the bottom navigation and its items' ids —
  // keeps the two reads one screen by the whole screen's ids, and the comparison scoped to the container tells the page
  // replaced. The live strokes from the recorded touch-downs (android-changed-a141-1.json).
  it('views-chrome-swap, a page swapped inside kept chrome, the live stroke from (540,1635): one screen by its ids, changed inside fragment_container — the page\'s ids alone gone', () => {
    const [one, two] = pair('views-chrome-swap');
    expect(['container:toolbar', 'container:fragment_container', 'container:bottom_navigation'].every((id) => one.identity.ownIds.has(id) && two.identity.ownIds.has(id))).toBe(true);
    expect(anotherScreen(one.identity, two.identity)).toBe(false);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1635 }])).toEqual({
      touchDowns: [{ x: 540, y: 1635 }],
      gone: ['lab.views-chrome-swap.page1', 'lab.views-chrome-swap.list', ...Array.from({ length: 9 }, (_, i) => `lab.views-chrome-swap.row${i + 1}`)],
      inside: 'fragment_container',
    });
  });

  // Its counters (ViewsChromeSwap.kt#ChromeScrollCell): a jump that carries every row the list showed out of the tree,
  // inside the same kept container — a scroll, each read the next's own ids under the container disjoint.
  it('views-chrome-fling, the live stroke from (540,1635): no change — the list it touched down on keeps its rect', () => {
    const [one, two] = pair('views-chrome-fling');
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1635 }])).toBeUndefined();
  });

  it('views-chrome-collapse, the live stroke from (540,1701): no change — the list grew as its header collapsed, and the read after still holds a scroll view under the touch-down inside the container', () => {
    const [one, two] = pair('views-chrome-collapse');
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1701 }])).toBeUndefined();
  });

  // The residual beside residual 22 (ADR 0018, its bullet "Told where it should not be"; backlog A145): the same
  // collapsing list edge to edge, in no kept container (ViewsChromeSwap.kt#ChromeScrollCell's EDGE_COLLAPSE), is asked
  // by the whole screen's ids alone, and its scroll view, grown on its top alone, does not persist under the
  // touch-down: a loud changed stop, as live (android-changed-a145-1…3.json, KNOWN). The live stroke from (540,1899).
  it('residual: views-edge-collapse, the live stroke from (540,1899): changed by the whole screen\'s ids — every row it listed gone, the list grown on its top alone', () => {
    const [one, two] = pair('views-edge-collapse');
    expect(anotherScreen(one.identity, two.identity)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1899 }])).toEqual({
      touchDowns: [{ x: 540, y: 1899 }],
      gone: Array.from({ length: 10 }, (_, i) => `lab.views-edge-collapse.row${i + 1}`),
    });
  });

  // Its counter (Views.kt#SwapCell's LIST): views-swap's page one swapped, edge to edge, for another list under the
  // touch-down whose rect differs from page one's on the top and both sides — a screen replaced, a scroll view under the
  // touch-down in both reads. The live stroke from (540,1833) (android-changed-a145-1…3.json).
  it("views-list-swap, the live stroke from (540,1833): changed — page one's ids all gone, though a scroll view lies under the touch-down in both reads", () => {
    const [one, two] = pair('views-list-swap');
    expect(anotherScreen(one.identity, two.identity)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1833 }])).toEqual({
      touchDowns: [{ x: 540, y: 1833 }],
      gone: ['lab.views-list-swap.page1', 'lab.views-list-swap.list', ...Array.from({ length: 11 }, (_, i) => `lab.views-list-swap.row${i + 1}`)],
    });
  });

  // A143 (residual 22): a real AppCompatActivity (ViewsAppCompat.kt#AppCompatCellActivity, NoActionBar, its own Toolbar
  // dev.averi.lab:id/toolbar the support ActionBar) shows views-swap's pages under that Toolbar, which both pages keep:
  // the two reads share it, so they are one screen, and no kept container holds the list (the page's holder has no
  // id), so nothing is told — the toolbar-tied swap residual 22 states. No live case; a stroke on the list at
  // (540,1802). views-appcompat-actionmode's pages each run an action mode, whose close button and title, inflated by
  // AppCompat's ActionBarContextView in the app's package, are listed by both pages too.
  it('views-appcompat-toolbar, a stroke on the list at (540,1802): one screen by the toolbar alone, so not told', () => {
    const [one, two] = pair('views-appcompat-toolbar');
    expect([...one.identity.ownIds].filter((id) => two.identity.ownIds.has(id))).toEqual(['container:toolbar']);
    expect(anotherScreen(one.identity, two.identity)).toBe(false);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])).toBeUndefined();
  });

  it("views-appcompat-actionmode, a stroke on the list at (540,1802): one screen by the action mode's close button and title and the toolbar, so not told", () => {
    const [one, two] = pair('views-appcompat-actionmode');
    expect([...one.identity.ownIds].filter((id) => two.identity.ownIds.has(id))).toEqual(['image:action_mode_close_button', 'text:action_bar_title', 'container:toolbar']);
    expect(anotherScreen(one.identity, two.identity)).toBe(false);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])).toBeUndefined();
  });

  // THE COST, stated (the same amendment): a read whose only ids are the platform's and AppCompat's sub-decor's — an
  // AppCompat screen whose views carry no id of the app's — has no id of its own, so it says nothing either way.
  it("a read whose only ids are the decor's and AppCompat's sub-decor's: no id of its own, so never another screen", () => {
    const decorOnly = screenIdentity(
      parseDump(`<hierarchy rotation="0">
<node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="android.widget.LinearLayout" resource-id="com.bank.app:id/action_bar_root" bounds="[0,66][1080,2094]">
    <node class="android.widget.FrameLayout" resource-id="com.bank.app:id/action_bar_container" bounds="[0,66][1080,220]">
      <node class="android.view.ViewGroup" resource-id="com.bank.app:id/action_bar" bounds="[0,66][1080,220]" />
    </node>
    <node class="android.widget.FrameLayout" resource-id="android:id/content" bounds="[0,220][1080,2094]">
      <node class="android.widget.TextView" text="Balance" bounds="[40,300][1040,400]" />
    </node>
  </node>
</node>
</hierarchy>`),
    );
    expect(decorOnly.ids.size).toBe(4);
    expect([...decorOnly.ownIds]).toEqual([]);
    expect(anotherScreen(decorOnly, read('views-appcompat-swap-two').identity)).toBe(false);
  });

  // Not the ActionBar alone: a window under three-button navigation, or one not edge to edge, lists the system-bar
  // background behind its bar — an android:id/ id, so not its own (residual 22: read from these dumps, not run live).
  it("bands-three-button, edge to edge under three-button navigation: its own ids are its five lab rows, the navigation bar's background left out", () => {
    const bands = read('bands-three-button');
    expect(bands.identity.ids.has('other:navigationBarBackground')).toBe(true);
    expect([...bands.identity.ownIds].sort()).toEqual(['N', 'O', 'Q', 'S', 'W'].map((row) => `other:lab.bands-three-button.${row}`));
  });

  it('bands-three-button, then bottom-sheet-dialog (not edge to edge): another screen — the navigation bar background both list is no id of either', () => {
    expect(anotherScreen(read('bands-three-button').identity, read('bottom-sheet-dialog').identity)).toBe(true);
  });

  // THE COST, stated (ADR 0018, the amendment "a framework id names no screen"): a read whose every id is the
  // platform's — the system's app chooser, a platform AlertDialog — has no id of its own, so it says nothing either way.
  it.each(['uiautomator-lab-resolver', 'uiautomator-lab-resolver-selected', 'uiautomator-lab-resolver-with-default-pair', 'uiautomator-lab-resolver-with-default-shared'])(
    '%s, the system chooser: every id android:id/, so no id of its own',
    (dump) => {
      const identity = screenIdentity(parseDump(readFileSync(new URL(`../fixtures/${dump}.xml`, import.meta.url), 'utf8')));
      expect(identity.ids.size).toBeGreaterThan(0);
      expect([...identity.ownIds]).toEqual([]);
    },
  );
});

// THE SCOPED COMPARISON's edges (ui-tree/read-tree.ts#keptScope; ADR 0018, the amendment "a page swapped inside a kept
// container"): views-chrome-swap's pair, each read edited at one point, the live touch-down (540,1635) inside
// fragment_container unless said otherwise. An edit that takes the scope away, or keeps an id of the page, leaves the
// reads one screen by their ids, and no change is told; a container at half the screen exactly, and a tie shallower
// than the container, keep the scope.
describe('screenChangedUnder inside a kept container — only where one container, the same in both reads, holds the strokes', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const xml = (dump: string): string => readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8');
  const read = (tree: UiNode): IdentifiedRead => ({ tree, identity: screenIdentity(tree) });
  const CONTAINER = /(resource-id="dev\.averi\.lab:id\/fragment_container"[^>]*bounds=")\[0,264\]\[1080,1934\]/;
  /** The dump with fragment_container laid at `bounds`. */
  const container = (dump: string, bounds: string): string => xml(dump).replace(CONTAINER, `$1${bounds}`);
  const AT = [{ x: 540, y: 1635 }];
  const changed = (before: string, after: string, touchDowns = AT) => screenChangedUnder(read(parseDump(before)), read(parseDump(after)), touchDowns);
  const ONE = xml('views-chrome-swap');
  const TWO = xml('views-chrome-swap-two');

  it('the pair as dumped: changed inside fragment_container (the control for every edit below)', () => {
    expect(changed(ONE, TWO)?.inside).toBe('fragment_container');
  });

  it('the container at half the screen exactly (1080x1110 of 1080x2220): changed; a pixel row less: no scope, no change', () => {
    const half = '[0,824][1080,1934]';
    expect(changed(container('views-chrome-swap', half), container('views-chrome-swap-two', half))?.inside).toBe('fragment_container');
    const short = '[0,825][1080,1934]';
    expect(changed(container('views-chrome-swap', short), container('views-chrome-swap-two', short))).toBeUndefined();
  });

  it('the container at another rect in the read after: no change', () => {
    expect(changed(ONE, container('views-chrome-swap-two', '[0,300][1080,1934]'))).toBeUndefined();
  });

  it("the container's id listed twice in the read after (a second, empty holder of that id, a container as the first is): no change", () => {
    const holder = zeroAreaView('dev.averi.lab:id/fragment_container', 0, 0).replace(/ \/>$/, `>${zeroAreaView('lab.views-chrome-swap.empty', 0, 0)}</node>`);
    const twice = TWO.replace('</node></hierarchy>', `${holder}</node></hierarchy>`);
    expect(twice).not.toBe(TWO);
    expect(changed(ONE, twice)).toBeUndefined();
  });

  it("the container's id listed twice in the read before (the same second holder): no change", () => {
    const holder = zeroAreaView('dev.averi.lab:id/fragment_container', 0, 0).replace(/ \/>$/, `>${zeroAreaView('lab.views-chrome-swap.empty', 0, 0)}</node>`);
    const twice = ONE.replace('</node></hierarchy>', `${holder}</node></hierarchy>`);
    expect(twice).not.toBe(ONE);
    expect(changed(twice, TWO)).toBeUndefined();
  });

  /** A container with id `id` at the rect fragment_container has, no children. */
  const twin = (id: string): string => zeroAreaView(`dev.averi.lab:id/${id}`, 0, 0).replace('bounds="[0,0][0,0]"', 'bounds="[0,264][1080,1934]"');
  /** The dump with `nodes` put just before the node whose resource-id is `id`, as its elder siblings. */
  const elderOf = (dump: string, id: string, nodes: string): string => {
    const edited = dump.replace(new RegExp(`<node [^>]*resource-id="${id.replace(/[.:/]/g, '\\$&')}"`), (node) => `${nodes}${node}`);
    expect(edited).not.toBe(dump);
    return edited;
  };

  it("a sibling of the container's, at its rect and kept as it is (the bottom navigation's elder): two at the deepest depth tie, no change", () => {
    const tied = (dump: string): string => elderOf(dump, 'dev.averi.lab:id/bottom_navigation', twin('twin'));
    expect(changed(tied(ONE), tied(TWO))).toBeUndefined();
  });

  it('two such containers tied at a shallower depth (the decor content\'s elder siblings): the deeper container still wins, changed inside fragment_container', () => {
    const shallow = (dump: string): string => elderOf(dump, 'android:id/content', twin('twin_a') + twin('twin_b'));
    expect(changed(shallow(ONE), shallow(TWO))?.inside).toBe('fragment_container');
  });

  it('touch-downs in two containers — the page, and the toolbar (540,187): no one container holds them, no change', () => {
    expect(changed(ONE, TWO, [...AT, { x: 540, y: 187 }])).toBeUndefined();
  });

  it("an id of the page kept inside the container (the read after's page frame given page one's id): no change", () => {
    expect(changed(ONE, TWO.replace('lab.views-chrome-swap.page2', 'lab.views-chrome-swap.page1'))).toBeUndefined();
  });

  it("the same two trees as another source gives them (WDA's root mark, no uiautomator mark): no change — the scope is uiautomator's alone", () => {
    const asWda = (tree: UiNode): UiNode => {
      const { activeWindowOnly: _w, paddedTouchTargets: _p, boundsCutAtScreen: _b, ...rest } = tree;
      return { ...rest, unclippedFrames: true };
    };
    expect(screenChangedUnder(read(asWda(parseDump(ONE))), read(asWda(parseDump(TWO))), AT)).toBeUndefined();
  });
});

// THE COST ON iOS, accepted (ADR 0018, "a screen frame's id names no screen"): UIKit's PopoverDismissRegion over the
// whole screen is a frame, so a stroke that replaces every identified row of the medium sheet as idb lists it
// (sheet-medium.idb.json, its S replaced by five rows) stops `changed` — loud, where it read a scroll before.
describe('screenChangedUnder on idb under the medium sheet — the dismiss region is a frame, so recycled rows read changed', () => {
  const TRUTH = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
  const sheet = parseIdbDescribeAll(readFileSync(new URL('sheet-medium.idb.json', TRUTH), 'utf8'));
  const rows = (from: number): UiNode[] =>
    Array.from({ length: 5 }, (_, i) => ({ role: 'button', label: null, identifier: `row_${from + i}`, value: null, rect: { x: 0, y: 500 + 52 * i, width: 402, height: 52 }, children: [] }));
  const read = (from: number): IdentifiedRead => {
    const tree: UiNode = { ...sheet, children: [...sheet.children.filter((n) => n.identifier !== 'lab.sheet-medium.S'), ...rows(from)] };
    return { tree, identity: screenIdentity(tree) };
  };

  it('rows 0–4, then rows 5–9, a stroke from a row: another screen, changed, the five rows gone and the region not', () => {
    const before = read(0);
    const after = read(5);
    expect(before.identity.ids.has('other:PopoverDismissRegion') && after.identity.ids.has('other:PopoverDismissRegion')).toBe(true);
    expect(anotherScreen(before.identity, after.identity)).toBe(true);
    expect(screenChangedUnder(before, after, [{ x: 201, y: 600 }])).toEqual({ touchDowns: [{ x: 201, y: 600 }], gone: ['row_0', 'row_1', 'row_2', 'row_3', 'row_4'] });
  });
});
