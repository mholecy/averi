import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
afterEach(() => {
  vi.useRealTimers();
});
import { readFile } from 'node:fs/promises';
import { PersistentReadError, type Rect, type UiNode } from '../../src/adapters/types.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { tapText } from '../../src/mcp/tool-text.js';
import { absenceError, AmbiguityRefusal, DEFAULT_POLL_MS, DEFAULT_SETTLE_TIMEOUT_MS, ElementNotFoundError, resolveNow, resolvePresent, resolveSettled, settleCadence, type ResolveOptions } from '../../src/interact/resolve.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { ClippedRefusal, CoveredRefusal, OffScreenRefusal } from '../../src/interact/tap-judgement.js';
import { fillField } from '../../src/interact/fill.js';
import { scrollUntilVisible } from '../../src/interact/scroll.js';
import { IOS_MIN_STATUS_BAND, iosSidewaysStatusBand, iosStatusBand } from '../../src/adapters/ios-screen-bands.js';
import { usableScreen } from '../../src/ui-tree/usable-screen.js';
import { tapElement } from '../../src/interact/tap.js';
import { COMPOSE, parseDump } from '../helpers/android-dumps.js';
import { CLASSIC_VIEWS, SETTINGS_ROW_SLIVER } from '../helpers/synthetic-android-trees.js';
import { bandNode, dropBand, el, FakeAdapter, iosLoginFake, node, recorded, resetLayout, screen } from '../helpers/fake.js';
import { missCarried, missNote, UnreadError } from '../../src/ui-tree/miss.js';
import { emptyDialog, spinnerDialog, spinnerSheet } from '../helpers/bare-presented.js';
import { bothPinnedRemedyText } from '../../src/ui-tree/remedy-text.js';
import { NO_EYES } from '../helpers/eyes.js';

const FAST = { eyes: NO_EYES, ambiguous: 'first' as const, timeoutMs: 60, pollMs: 2 };
const FIRST = { ambiguous: 'first' as const };
const REFUSE = { ambiguous: 'refuse' as const };
/** A rendered screen holding nothing a test looks for: one text, so the read is not bare (an empty `screen()` is — ui-tree/miss.ts's `bare`). */
const rendered = (): UiNode => screen(node({ role: 'text', label: 'Home' }));

describe('resolveSettled — the deadline rule (2026-10-05)', () => {
  // The optional-tap shape: timeout 1500 (optionalTimeoutMs), poll 500, a
  // 600 ms uiautomator dump, a STATIC element. Two reads prove it still
  // (0→600, pause →1100, 1100→1700) and the second starts inside the
  // deadline, so it is taken. A cut of this that projected the previous
  // round's cost threw after ONE read at 615 ms — every tap and fill in a
  // flow would have lost its second look.
  it('a static element under a slow dump resolves in two reads, the second starting inside the deadline', async () => {
    useVirtualTime();
    resetLayout();
    const fake = new FakeAdapter({ s: screen(el({ role: 'button', identifier: 'target' })) }, 's');
    const origTree = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      reads += 1;
      vi.advanceTimersByTime(600);
      return origTree();
    };
    const resolved = await resolveSettled(fake, { id: 'target' }, { ambiguous: 'first', timeoutMs: 1500, pollMs: 500 });
    expect(resolved.node.identifier).toBe('target');
    expect(reads).toBe(2);
  });
});

describe('resolveNow — the one resolution policy, applied to one tree', () => {
  it('a zero-area node is never a target: the real node wins even when the ghost comes first', () => {
    resetLayout();
    const ghost = node({ role: 'other', identifier: 'tab', rect: { x: 5, y: 5, width: 0, height: 0 } });
    const real = el({ role: 'button', identifier: 'tab' });
    const tree = screen(ghost, real);
    expect(resolveNow(tree, { id: 'tab' }, FIRST)).toEqual({ node: real });
    expect(resolveNow(tree, 'id:tab', REFUSE)).toEqual({ node: real }); // the selector-string vocabulary, same policy, either mode
  });

  it('nothing actionable is undefined, not an error — a poller treats it as a miss', () => {
    resetLayout();
    const ghost = node({ identifier: 'tab', rect: { x: 5, y: 5, width: 0, height: 0 } });
    expect(resolveNow(screen(ghost), { id: 'tab' }, FIRST)).toBeUndefined();
    expect(resolveNow(screen(), 'id:tab', REFUSE)).toBeUndefined();
  });

  // A116: WDA types a search bar's field `SearchField`, which reads `textfield` (adapters/ios-node.ts#IOS_ROLE_MAP), and
  // an empty one's value is its placeholder, "Search" — so `text:Search` counts it among the interactive matches. On
  // mp-native's Account Detail it ties with the search button (idb, which types the field `TextField`, ties them too),
  // and the selector is refused; on the stock Contacts sheet it is the one interactive match beside the magnifier image.
  it('`text:Search` under WDA: the search field ties with a search button, and wins over a magnifier image', async () => {
    const wda = async (name: string) => parseWdaSource(await readFile(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'));
    const detail = await wda('wda-capture-account-detail-bar-shown');
    expect(() => resolveNow(detail, 'text:Search', REFUSE)).toThrow(
      new AmbiguityRefusal(
        'Selector matches 2 elements: text:Search\n' +
          '  textfield id=accounts.detail.search_field label=null\n' +
          '  button id=accounts.detail.search_button label="Search"\n' +
          'Narrow it (add role:, id: or an exact text:) so exactly one element matches',
      ),
    );
    const contacts = await wda('wda-capture-contacts-new-contact');
    expect(resolveNow(contacts, 'text:Search', REFUSE)).toEqual({
      node: expect.objectContaining({ role: 'textfield', label: 'Search', value: 'Search', rect: { x: 28, y: 808, width: 286, height: 28 } }),
      note: '2 matches; picked the only interactive one (textfield)',
    });
  });

  it('among several matches the only interactive one wins, with the note preferInteractive produces', () => {
    // The iOS field convention: title and error labels share the field's identifier.
    resetLayout();
    const field = el({ role: 'textfield', identifier: 'amount' });
    const tree = screen(el({ role: 'text', identifier: 'amount', label: 'Amount' }), field, el({ role: 'text', identifier: 'amount', label: 'Too small' }));
    const resolved = resolveNow(tree, { id: 'amount' }, REFUSE); // not ambiguous once the tie-breaker applies, so even refuse mode answers
    expect(resolved?.node).toBe(field);
    expect(resolved?.note).toBe('3 matches; picked the only interactive one (textfield)');
  });

  describe('still ambiguous after the tie-breakers: the caller\'s mode decides', () => {
    const twoButtons = () => {
      resetLayout();
      const a = el({ role: 'button', identifier: 'dup', label: 'A' });
      const b = el({ role: 'button', identifier: 'dup', label: 'B' });
      return { a, tree: screen(a, b) };
    };

    it("'first' (the flow engine) picks the first and says so in the note", () => {
      const { a, tree } = twoButtons();
      const resolved = resolveNow(tree, 'id:dup', FIRST);
      expect(resolved?.node).toBe(a);
      expect(resolved?.note).toBe('2 matches, none uniquely interactive; picked the first (button id=dup label="A"; button id=dup label="B")');
    });

    it("'refuse' (the MCP tools) throws with the candidates listed, in the pre-interact resolveOne wording", () => {
      const { tree } = twoButtons();
      expect(() => resolveNow(tree, 'id:dup', REFUSE)).toThrow(
        'Selector matches 2 elements: id:dup\n  button id=dup label="A"\n  button id=dup label="B"\nNarrow it (add role:, id: or an exact text:) so exactly one element matches',
      );
      // An ElementSpec target is described in its own vocabulary.
      expect(() => resolveNow(tree, { id: 'dup' }, REFUSE)).toThrow(/Selector matches 2 elements: id:"dup"/);
    });

    it('more than five candidates: both modes list the first five and say how many more there are', () => {
      resetLayout();
      const tree = screen(...['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((label) => el({ role: 'button', identifier: 'dup', label })));
      const listed = ['A', 'B', 'C', 'D', 'E'].map((l) => `button id=dup label="${l}"`);
      expect(() => resolveNow(tree, 'id:dup', REFUSE)).toThrow(
        `Selector matches 7 elements: id:dup\n  ${listed.join('\n  ')}\n  …and 2 more\nNarrow it (add role:, id: or an exact text:) so exactly one element matches`,
      );
      expect(resolveNow(tree, 'id:dup', FIRST)?.note).toBe(`7 matches, none uniquely interactive; picked the first (${listed.join('; ')}; …and 2 more)`);
    });

    // A54: an Android EditText with no content-desc is labelled by its own text (android-tree-dialect.ts), which may be a
    // password typed a moment ago; a fill's re-read lists it when a second match appears mid-fill.
    it('an input labelled by its own text is listed by the length of that text and its rect, in both modes; any other label as it is', () => {
      resetLayout();
      const tree = screen(
        el({ role: 'textfield', identifier: 'dup', label: 'zq7vXk2§', value: 'zq7vXk2§' }),
        el({ role: 'textfield', identifier: 'dup', label: ' 1 ', value: '1' }),
        el({ role: 'textfield', identifier: 'dup', label: 'Amount', value: '12' }),
        el({ role: 'text', identifier: 'dup', label: 'Accounts', value: 'Accounts' }),
      );
      // Its rect beside the length: two inputs without an id are still told apart.
      const listed =
        'textfield id=dup label=<its text, 8 characters> at 0,20 100x10; textfield id=dup label=<its text, 1 character> at 0,40 100x10; ' +
        'textfield id=dup label="Amount"; text id=dup label="Accounts"';
      expect(resolveNow(tree, 'id:dup', FIRST)?.note).toBe(`4 matches, none uniquely interactive; picked the first (${listed})`);
      expect(() => resolveNow(tree, 'id:dup', REFUSE)).toThrow(`Selector matches 4 elements: id:dup\n  ${listed.split('; ').join('\n  ')}\n`);
    });

    // A54: a fill's re-reads after the focus tap, when any label may hold the field's text in any form an app makes of it.
    it('naming every-label: every label by its length and rect, none in words, in both modes', () => {
      resetLayout();
      const tree = screen(
        el({ role: 'textfield', identifier: 'dup', label: 'ZQ7VXK2§, Password', value: '••••••••' }),
        el({ role: 'textfield', identifier: 'dup', label: ' zq7vX ', value: 'zq7vX' }),
        el({ role: 'textfield', identifier: 'dup', label: null, value: 'Card 73 198 462' }),
      );
      const listed = 'textfield id=dup label=<18 characters> at 0,20 100x10; textfield id=dup label=<5 characters> at 0,40 100x10; textfield id=dup label=null at 0,60 100x10';
      expect(resolveNow(tree, 'id:dup', { ...FIRST, naming: 'every-label' })?.note).toBe(`3 matches, none uniquely interactive; picked the first (${listed})`);
      expect(() => resolveNow(tree, 'id:dup', { ...REFUSE, naming: 'every-label' })).toThrow(`Selector matches 3 elements: id:dup\n  ${listed.split('; ').join('\n  ')}\n`);
      // Without it, the same candidates as every verb lists them: the app's label quoted.
      expect(resolveNow(tree, 'id:dup', FIRST)?.note).toContain('label="ZQ7VXK2§, Password"');
    });

    // A147: the assert's subject policy quotes an input's own text, so an ambiguity's list of other nodes cannot take it.
    it('naming takes no subject policy (a type check)', () => {
      // @ts-expect-error — ResolveOptions.naming is a NamingPolicy, never node-words.ts#SubjectPolicy
      const naming: ResolveOptions['naming'] = 'subject';
      expect(naming).toBe('subject');
    });

    it('a refusal is not a miss: resolveSettled propagates it at once instead of waiting out the budget', async () => {
      const { tree } = twoButtons();
      const fake = new FakeAdapter({ s: tree }, 's');
      let reads = 0;
      const real = fake.uiTree.bind(fake);
      fake.uiTree = async () => (reads++, real());
      const started = Date.now();
      const error = await resolveSettled(fake, 'id:dup', { ...REFUSE, timeoutMs: 2_000, pollMs: 2 }).catch((e: unknown) => e);
      expect((error as Error).message).toMatch(/Selector matches 2 elements/);
      // A refusal is a selector problem, never absence: an optional step
      // that hits one must quote it, not read "(not present)".
      expect(error).toBeInstanceOf(AmbiguityRefusal);
      expect(error).not.toBeInstanceOf(ElementNotFoundError);
      expect(reads).toBe(1);
      expect(Date.now() - started).toBeLessThan(500);
    });
  });

  it('a single match carries no note', () => {
    resetLayout();
    const only = el({ role: 'text', identifier: 'x' });
    expect(resolveNow(screen(only), { id: 'x' }, FIRST)).toEqual({ node: only });
  });
});

describe('resolveSettled — appear AND hold still', () => {
  /** A target whose y follows `positions` read by read, then stays at the last one. */
  function animated(positions: number[]) {
    resetLayout();
    const target = el({ role: 'button', identifier: 'tab' });
    const dash = screen(target);
    let reads = 0;
    class AnimatedFake extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        target.rect = { ...target.rect, y: positions[Math.min(reads++, positions.length - 1)] };
        return structuredClone(dash);
      }
    }
    return { fake: new AnimatedFake({ dash }, 'dash'), reads: () => reads };
  }

  it('returns the node only once its rect is identical in two consecutive reads', async () => {
    const { fake, reads } = animated([100, 160, 220, 220, 220]);
    const { node: settled } = await resolveSettled(fake, { id: 'tab' }, FAST);
    expect(settled.rect.y).toBe(220);
    expect(reads()).toBe(4); // 100, 160, 220, 220 — the fourth read is the confirming one
  });

  it('a node that vanishes between reads must prove it holds still again', async () => {
    resetLayout();
    const target = el({ role: 'button', identifier: 'tab' });
    const withTarget = screen(target);
    const without = screen();
    const sequence = [withTarget, without, withTarget, withTarget];
    let reads = 0;
    class BlinkingFake extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        return structuredClone(sequence[Math.min(reads++, sequence.length - 1)]);
      }
    }
    await resolveSettled(new BlinkingFake({ withTarget }, 'withTarget'), { id: 'tab' }, FAST);
    // Reads 1 and 3 show the same rect, but read 2 reset the comparison, so
    // the settle is confirmed by read 4, not read 3.
    expect(reads).toBe(4);
  });

  // The two ways a settle wait ends are two sentences, and only the first is
  // ElementNotFoundError: worded alike, the flow's `optional:` would have to
  // guess which one it got.
  it('a target that NEVER resolves times out as ElementNotFoundError, worded "to appear" — nothing about settling', async () => {
    resetLayout();
    const fake = new FakeAdapter({ s: rendered() }, 's');
    const error = await resolveSettled(fake, { id: 'nope' }, { ...FIRST, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe('Timed out after 20ms waiting for element id:"nope" to appear');
  });

  it('a target that was FOUND but never held still is a plain Error worded "to hold still", never ElementNotFoundError', async () => {
    // Every read moves it: found on every round, settled on none.
    const { fake } = animated(Array.from({ length: 1_000 }, (_, i) => 100 + i));
    const error = await resolveSettled(fake, { id: 'tab' }, { ...FIRST, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(
      'Timed out after 20ms waiting for element id:"tab" to hold still (found, but never at the same position in two consecutive reads)',
    );
  });

  it('a target found ONCE and then gone is "found", not ElementNotFoundError: one sighting is a fact about the screen', async () => {
    resetLayout();
    const target = el({ role: 'button', identifier: 'tab' });
    const withTarget = screen(target);
    const without = screen();
    let reads = 0;
    class GoneFake extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        return structuredClone(reads++ === 0 ? withTarget : without);
      }
    }
    const error = await resolveSettled(new GoneFake({ withTarget }, 'withTarget'), { id: 'tab' }, { ...FIRST, timeoutMs: 20, pollMs: 2 }).catch(
      (e: unknown) => e,
    );
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toMatch(/to hold still \(found, /);
  });

  // docs/bugs/2026-10-09-hold-still-timeout-after-one-read-blames-a-moving-
  // element.md: the first WDA tap after WebDriverAgent starts spent the 5 s
  // budget inside ONE read (start-up ≈4–5 s) of a title that never moves
  // (`135,73 131x22`), and the timeout said two reads disagreed.
  describe('a budget spent inside the first read: one sighting, no second read', () => {
    /** The SWIFT title; read 1 outlasts the budget, the later ones answer `next(read)`. */
    function wdaStart(next: (read: number, title: UiNode) => UiNode | Error) {
      resetLayout();
      const title = node({ role: 'text', identifier: 'swift_payment.form.title', label: 'SWIFT', rect: { x: 135, y: 73, width: 131, height: 22 } });
      const root = node({ role: 'application', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [title] });
      let reads = 0;
      const fake = new FakeAdapter({ root }, 'root');
      fake.uiTree = async () => {
        reads++;
        if (reads === 1) {
          await new Promise((r) => setTimeout(r, 30)); // WDA starting: the whole 20 ms budget
          return structuredClone(root);
        }
        const answer = next(reads, title);
        if (answer instanceof Error) throw answer;
        return structuredClone(answer);
      };
      return { fake, root, reads: () => reads };
    }
    const BUDGET = { ...FIRST, timeoutMs: 20, pollMs: 2 };

    it('a static element: one more read at the same rect settles it — no timeout', async () => {
      const { fake, root, reads } = wdaStart(() => root);
      const { node: settled } = await resolveSettled(fake, 'id:swift_payment.form.title', BUDGET);
      expect(settled.rect).toEqual({ x: 135, y: 73, width: 131, height: 22 });
      expect(reads()).toBe(2);
    });

    it('the late read fails: "found once, but no second read came", the read error beneath — never "two consecutive reads"', async () => {
      const { fake, reads } = wdaStart(() => new Error('WDA session not created'));
      const error = await resolveSettled(fake, 'id:swift_payment.form.title', BUDGET).catch((e: unknown) => e);
      expect(reads()).toBe(2);
      expect(error).not.toBeInstanceOf(ElementNotFoundError);
      expect((error as Error).message.split('\n')).toEqual([
        'Timed out after 20ms waiting for element id:swift_payment.form.title to hold still (found once, but no second read came within the budget to confirm its position)',
        '  (last UI tree read failed: WDA session not created)',
      ]);
    });

    // A165's review (M3): the timeout carries the read error's later lines as data, for a one-line reader to say once.
    it('the late read fails with advice beneath its first line: an UnreadError carrying it, the message unchanged', async () => {
      const { fake } = wdaStart(() => new Error('WDA session not created\nRestart it:  terminate_app'));
      const error = await resolveSettled(fake, 'id:swift_payment.form.title', BUDGET).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnreadError);
      expect((error as UnreadError).readAdvice).toBe('Restart it:  terminate_app');
      expect((error as Error).message.split('\n').slice(1)).toEqual(['  (last UI tree read failed: WDA session not created', '   Restart it:  terminate_app)']);
    });

    // D21: the late read is a read like pollTree's — a read no wait cures is thrown as it came, not wrapped in a plain
    // timeout (which an `optional:` would skip as an absent element).
    it('the late read meets a PersistentReadError: thrown as it came, not as a timeout', async () => {
      const wedged = new PersistentReadError('wedged until a reboot');
      const { fake, reads } = wdaStart(() => wedged);
      await expect(resolveSettled(fake, 'id:swift_payment.form.title', BUDGET)).rejects.toBe(wedged);
      expect(reads()).toBe(2);
    });

    it('the late read no longer finds it: said exactly — the one read after the budget did not find it again; no read error', async () => {
      const { fake } = wdaStart(() => node({ role: 'application', rect: { x: 0, y: 0, width: 402, height: 874 } }));
      const error = await resolveSettled(fake, 'id:swift_payment.form.title', BUDGET).catch((e: unknown) => e);
      expect((error as Error).message).toBe(
        'Timed out after 20ms waiting for element id:swift_payment.form.title to hold still (found once; the one read after the budget did not find it again)',
      );
    });

    it('the late read finds it elsewhere: genuine movement keeps "never at the same position in two consecutive reads"', async () => {
      const { fake, root } = wdaStart((_, title) => {
        title.rect = { ...title.rect, y: 120 };
        return root;
      });
      const error = await resolveSettled(fake, 'id:swift_payment.form.title', BUDGET).catch((e: unknown) => e);
      expect((error as Error).message).toBe(
        'Timed out after 20ms waiting for element id:swift_payment.form.title to hold still (found, but never at the same position in two consecutive reads)',
      );
    });
  });

  // The extra read follows a RUN of one sighting,
  // not one sighting in all — a target seen, gone, and seen again only on a
  // slow last read had no second read either.
  describe('the extra read follows a run of one sighting at the end of the budget', () => {
    /** Read 1 sees the title at y 73; then it is gone until 12 ms in; the read that finds it again (at y 120) outlasts the budget. */
    function seenGoneSeenLate(late: () => 'same' | Error) {
      resetLayout();
      const title = node({ role: 'text', identifier: 'title', label: 'SWIFT', rect: { x: 135, y: 73, width: 131, height: 22 } });
      const withTitle = () => node({ role: 'application', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [structuredClone(title)] });
      const without = node({ role: 'application', rect: { x: 0, y: 0, width: 402, height: 874 } });
      const fake = new FakeAdapter({ without }, 'without');
      const start = Date.now();
      let reads = 0;
      let goneReads = 0;
      let phase: 'first' | 'gone' | 'late' | 'after' = 'first';
      fake.uiTree = async () => {
        reads++;
        if (phase === 'first') {
          phase = 'gone';
          return withTitle();
        }
        // At least one read without it, whatever the clock: a stalled first poll must not skip the gap.
        if (phase === 'gone' && (goneReads === 0 || Date.now() - start < 12)) {
          goneReads++;
          return structuredClone(without);
        }
        if (phase === 'gone') {
          phase = 'late';
          title.rect = { ...title.rect, y: 120 };
          await new Promise((r) => setTimeout(r, 30)); // the slow read the budget ends inside
          phase = 'after';
          return withTitle();
        }
        const answer = late();
        if (answer instanceof Error) throw answer;
        return withTitle();
      };
      return { fake, reads: () => reads };
    }
    const BUDGET = { ...FIRST, timeoutMs: 20, pollMs: 2 };

    it('seen, gone, seen again at the end: one more read at the same rect settles it', async () => {
      const { fake } = seenGoneSeenLate(() => 'same');
      const { node: settled } = await resolveSettled(fake, 'id:title', BUDGET);
      expect(settled.rect.y).toBe(120);
    });

    it('seen, gone, seen again at the end, then the late read fails: "found on the last read, but no second read came"', async () => {
      const { fake } = seenGoneSeenLate(() => new Error('device offline'));
      const error = await resolveSettled(fake, 'id:title', BUDGET).catch((e: unknown) => e);
      expect((error as Error).message.split('\n')).toEqual([
        'Timed out after 20ms waiting for element id:title to hold still (found on the last read, but no second read came within the budget to confirm its position)',
        '  (last UI tree read failed: device offline)',
      ]);
    });

    it('an element that moves on every read within the budget gets NO extra read: the timeout says found, but never at the same position in two consecutive reads', async () => {
      // It moves on every read the poll makes, the last of them a slow one
      // that outlasts the budget; any read after that finds it where that
      // one did — so an extra read here would wrongly settle it.
      resetLayout();
      const target = el({ role: 'button', identifier: 'tab' });
      const dash = screen(target);
      const fake = new FakeAdapter({ dash }, 'dash');
      const start = Date.now();
      let y = 100;
      let slowDone = false;
      fake.uiTree = async () => {
        if (!slowDone) {
          y++;
          if (Date.now() - start >= 12) {
            await new Promise((r) => setTimeout(r, 30));
            slowDone = true;
          }
        }
        target.rect = { ...target.rect, y };
        return structuredClone(dash);
      };
      const error = await resolveSettled(fake, 'id:tab', BUDGET).catch((e: unknown) => e);
      expect((error as Error).message).toBe(
        'Timed out after 20ms waiting for element id:tab to hold still (found, but never at the same position in two consecutive reads)',
      );
    });
  });

  it('a wait that read good trees and then LOST the device is not ElementNotFoundError: the last read is the fresher fact', async () => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    const real = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      if (reads++ === 0) return real();
      throw new Error('device offline');
    };
    const error = await resolveSettled(fake, 'id:nope', { ...FIRST, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect(reads).toBeGreaterThan(1);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message.split('\n')).toEqual([
      'Timed out after 20ms waiting for element id:nope to appear',
      '  (last UI tree read failed: device offline)',
    ]);
  });

  it('a wait that read NO tree is not ElementNotFoundError: nobody saw the screen, so absence is not a finding', async () => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    fake.uiTree = async () => {
      throw new Error('device offline');
    };
    const error = await resolveSettled(fake, 'id:nope', { ...FIRST, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message.split('\n')).toEqual([
      'Timed out after 20ms waiting for element id:nope to appear',
      '  (last UI tree read failed: device offline)',
    ]);
  });

  it('quotes the last tree-read error beneath a timeout, so a dead device never reads as a slow screen', async () => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    fake.uiTree = async () => {
      throw new Error('uiautomator dump returned no XML');
    };
    await expect(resolveSettled(fake, 'id:nope', { ...REFUSE, timeoutMs: 20, pollMs: 2 })).rejects.toThrow(
      /Timed out after 20ms[\s\S]*last UI tree read failed: uiautomator dump returned no XML/,
    );
  });

  it('the default budget is the 5 s the tap: step documents, named once', () => {
    expect(DEFAULT_SETTLE_TIMEOUT_MS).toBe(5_000);
  });
});

describe('absenceError — the one rule for when a wait that gave up is absence (2026-10-08)', () => {
  const offline = new Error('device offline');
  it.each([
    ['never sighted, trees read, last read good', { sighted: false, treesRead: 3 }, true],
    ['sighted', { sighted: true, treesRead: 3 }, false],
    ['no tree read', { sighted: false, treesRead: 0, readError: offline }, false],
    ['trees read, then the last read failed', { sighted: false, treesRead: 3, readError: offline }, false],
  ])('%s', (_, seen, absent) => {
    const error = absenceError('the message', seen);
    expect(error.message).toBe('the message');
    expect(error instanceof ElementNotFoundError).toBe(absent);
  });
});

describe('resolvePresent — appear only, the optional tap\'s presence check (2026-10-08)', () => {
  it('one sighting is enough: no second read to prove the rect still', async () => {
    resetLayout();
    const fake = new FakeAdapter({ s: screen(el({ role: 'button', identifier: 'promo' })) }, 's');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const { node: found } = await resolvePresent(fake, { id: 'promo' }, { ...FIRST, timeoutMs: 0, pollMs: 2 });
    expect(found.identifier).toBe('promo');
    expect(reads).toBe(1);
  });

  it('a zero-area ghost is not a sighting: the same policy as the tap that would follow', async () => {
    resetLayout();
    const ghost = node({ identifier: 'promo', rect: { x: 0, y: 0, width: 0, height: 0 } });
    const fake = new FakeAdapter({ s: screen(ghost) }, 's');
    await expect(resolvePresent(fake, { id: 'promo' }, { ...FIRST, timeoutMs: 0, pollMs: 2 })).rejects.toBeInstanceOf(ElementNotFoundError);
  });

  it('an absent target is ElementNotFoundError in the never-found wording, after one read even on a zero budget', async () => {
    const fake = new FakeAdapter({ s: rendered() }, 's');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const error = await resolvePresent(fake, { id: 'promo' }, { ...FIRST, timeoutMs: 0, pollMs: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe('Timed out after 0ms waiting for element id:"promo" to appear');
    expect(reads).toBe(1);
  });
});

describe('tapElement', () => {
  it('taps the center of the settled node and reports how it was chosen', async () => {
    resetLayout();
    const ghost = node({ identifier: 'go', rect: { x: 0, y: 0, width: 0, height: 0 } });
    const label = el({ role: 'text', identifier: 'go', label: 'Go' });
    const button = el({ role: 'button', identifier: 'go' });
    const fake = new FakeAdapter({ s: screen(ghost, label, button) }, 's');
    const { note } = await tapElement(fake, 'id:go', FAST);
    expect(fake.taps).toEqual(['go']);
    expect(note).toBe('2 matches; picked the only interactive one (button)');
  });

  it('polls instead of asking the adapter for its one-shot settle retry', async () => {
    resetLayout();
    const fake = new FakeAdapter({ s: screen(el({ role: 'button', identifier: 'go' })) }, 's');
    const opts: unknown[] = [];
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async (o?: { settle?: boolean }) => (opts.push(o), real());
    await tapElement(fake, { id: 'go' }, FAST);
    expect(opts.length).toBeGreaterThanOrEqual(2);
    expect(opts.every((o) => o === undefined || (o as { settle?: boolean }).settle !== true)).toBe(true);
  });

  it('a target that never appears fails with the settle wording — the same error a flow tap: throws', async () => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    await expect(tapElement(fake, 'id:nope', { eyes: NO_EYES, ...REFUSE, timeoutMs: 10, pollMs: 2 })).rejects.toThrow(
      /Timed out after 10ms waiting for element id:nope to appear/,
    );
    expect(fake.taps).toEqual([]);
  });

  it("in 'refuse' mode an ambiguous selector taps NOTHING — the login-screen case", async () => {
    resetLayout();
    const fake = new FakeAdapter(
      { s: screen(el({ role: 'textfield', identifier: 'username' }), el({ role: 'textfield', identifier: 'password' })) },
      's',
    );
    await expect(tapElement(fake, 'role:textfield', { eyes: NO_EYES, ...REFUSE, timeoutMs: 50, pollMs: 2 })).rejects.toThrow(
      /Selector matches 2 elements: role:textfield/,
    );
    expect(fake.taps).toEqual([]);
  });
});

/**
 * A tap on a resolved node whose centre lies off the screen is refused,
 * nothing sent (2026-10-08, docs/bugs/2026-10-08-ios-tap-off-screen-reported-done.md):
 * idb lists a scroll view's content below the fold with its real rects, and
 * the tap went to a point below the 874-pt screen and reported "Tapped".
 */
describe('a tap target off the screen (2026-10-08)', () => {
  /** The measured SWIFT form, in points: 402×874, the amount field on screen, two fields below the fold. */
  const swiftForm = () => {
    const fake = new FakeAdapter(
      {
        form: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 402, height: 874 },
          children: [
            node({ role: 'textfield', identifier: 'amount', rect: { x: 24, y: 300, width: 354, height: 44 } }),
            node({ role: 'text', label: 'Payee’s street', identifier: 'TextFieldWithComponentStyle', rect: { x: 42, y: 885, width: 103, height: 20 } }),
            node({ role: 'text', label: 'Payee’s bank city*', rect: { x: 42, y: 1157, width: 136, height: 20 } }),
          ],
        }),
      },
      'form',
    );
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    return fake;
  };

  it('the measured rects (y 885, y 1157 on a 402x874 screen): refused, nothing tapped', async () => {
    const fake = swiftForm();
    const street = await tapElement(fake, 'text:"Payee’s street"', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 }).catch((e: unknown) => e);
    expect(street).toBeInstanceOf(OffScreenRefusal);
    expect((street as Error).message).toBe(
      'text:"Payee’s street" is off screen at (94,895) on a 402x874 screen (rect 42,885 103x20) — scroll_until it first; nothing was tapped',
    );
    await expect(tapElement(fake, 'text:"Payee’s bank city*"', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 })).rejects.toThrow(
      'text:"Payee’s bank city*" is off screen at (110,1167) on a 402x874 screen (rect 42,1157 136x20)',
    );
    expect(fake.tapPoints).toEqual([]);
    // The on-screen field beside them taps as before.
    await tapElement(fake, 'id:amount', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 });
    expect(fake.taps).toEqual(['amount']);
  });

  it('partly on screen: the centre decides — on screen, tapped at the centre; off, refused with how much shows', async () => {
    const fake = swiftForm();
    const street = () => fake.live().children[1];
    street().rect = { x: 42, y: 860, width: 103, height: 20 }; // centre (94,870): on screen, 14 of 20 pt visible
    await tapElement(fake, 'text:"Payee’s street"', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 });
    expect(fake.tapPoints).toEqual([{ x: 94, y: 870 }]);
    street().rect = { x: 42, y: 866, width: 103, height: 20 }; // centre (94,876): off, 8 of 20 pt visible
    await expect(tapElement(fake, 'text:"Payee’s street"', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 })).rejects.toThrow(
      'text:"Payee’s street" is off screen at (94,876) on a 402x874 screen — only 40% of it (rect 42,866 103x20) is on screen, and a tap goes to its centre — scroll_until it with fully: true first; nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([{ x: 94, y: 870 }]);
  });

  it('no screen to judge by — the device size unreadable and no window in the tree: the tap goes ahead (fail open)', async () => {
    resetLayout();
    const fake = new FakeAdapter({ s: node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ role: 'button', identifier: 'go', rect: { x: 40, y: 3000, width: 100, height: 20 } })] }) }, 's');
    fake.viewport = async () => {
      throw new Error('idb describe: no screen_dimensions');
    };
    await tapElement(fake, 'id:go', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 });
    expect(fake.taps).toEqual(['go']);
  });

  it('the fill\'s focus tap goes through the same check: refused before anything is tapped or typed', async () => {
    const fake = swiftForm();
    fake.live().children[1].role = 'textfield';
    await expect(fillField(fake, 'text:"Payee’s street"', 'Main St 1', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 })).rejects.toBeInstanceOf(OffScreenRefusal);
    expect(fake.tapPoints).toEqual([]);
    expect(fake.typed).toEqual([]);
  });

  it('a node the keyboard guard\'s dismissal moved off screen (the keyboard-avoiding layout scrolling back): refused, quoting what was sent first', async () => {
    const fake = iosLoginFake({
      onTap: (id, self) => {
        if (id !== 'login_title') return;
        dropBand(self.live());
        self.live().children[2].rect = { x: 36, y: 900, width: 141, height: 48 }; // login_submit, below the fold once the keyboard is gone
      },
    });
    fake.viewportSize = { width: 402, height: 874 };
    const error = await tapElement(fake, 'id:login_submit', { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2, dismissals: [{ kind: 'tap', target: { id: 'login_title' } }] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OffScreenRefusal);
    expect((error as Error).message).toBe(
      'id:login_submit was not tapped: after id:"login_title" was tapped at (201,303) to hide the soft keyboard, it is off screen at (107,924) on a 402x874 screen (rect 36,900 141x48) — scroll_until it first',
    );
    expect(fake.taps).toEqual(['login_title']);
  });
});

/**
 * A tap on a resolved node whose centre lies under a node drawn over it — the app's own pinned chrome — goes to an
 * uncovered piece of it when one is large enough, and is refused otherwise (2026-10-09,
 * docs/bugs/2026-10-08-tap-and-scroll-until-ignore-pinned-app-chrome.md). Measured on mp-native's SWIFT form under idb
 * (402×874 pt): `priority_select` at `24,771 354x52`, its centre (201,797) on the CONTINUE bar `24,780 354x44`, listed
 * LAST in idb's flat list; "Tapped" went to the disabled CONTINUE and nothing opened.
 */
describe('a tap target under the app\'s chrome (2026-10-09)', () => {
  /** CONTINUE as averi names it: listed last in idb's flat list, pinned at its bottom, so its reach runs to the screen's (draw-order.ts#bottomPinned). */
  const CONTINUE = 'button "Continue to summary" (24,780 354x44, reaching 24,780 354x94)';
  /** The SWIFT form as idb lists it: flat under a 0×0 root, the Application first, the CONTINUE bar last; `priority_select` at `y`. */
  const swiftForm = (y = 771) => {
    const fake = new FakeAdapter(
      {
        form: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 0, height: 0 },
          flatList: true,
          children: [
            node({ role: 'other', label: 'mp-native', rect: { x: 0, y: 0, width: 402, height: 874 } }),
            node({ role: 'button', label: 'BackButton', identifier: 'back', rect: { x: 30, y: 70, width: 28, height: 28 } }),
            node({ role: 'textfield', identifier: 'swift_payment.form.amount_input', rect: { x: 24, y: 300, width: 354, height: 44 } }),
            node({ role: 'button', label: 'Priority*', identifier: 'swift_payment.form.priority_select', rect: { x: 24, y, width: 354, height: 52 } }),
            node({ role: 'button', label: 'Continue to summary', identifier: 'swift_payment.form.continue_button', rect: { x: 24, y: 780, width: 354, height: 44 } }),
          ],
        }),
      },
      'form',
    );
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    return fake;
  };
  const PRIORITY = 'id:swift_payment.form.priority_select';
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 };

  it('the measured rest position (y 771): only the top 9 pt show — refused, naming the bar, nothing tapped', async () => {
    const fake = swiftForm();
    const error = await tapElement(fake, PRIORITY, OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CoveredRefusal);
    expect((error as Error).message).toBe(
      `${PRIORITY} is under ${CONTINUE} at its centre (201,797), drawn over it; only a 354x9 part of it shows, ` +
        'under the 24x24 a tap may be moved to — scroll_until it first; nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
  });

  it('at y 754 the centre (201,780) is on the bar but a 26-pt strip shows above it: tapped there, and the result says so', async () => {
    const fake = swiftForm(754);
    const result = await tapElement(fake, PRIORITY, OPTS);
    expect(fake.tapPoints).toEqual([{ x: 201, y: 767 }]);
    expect(result.moved).toBe(`at (201,767) — its centre (201,780) is under ${CONTINUE}, drawn over it; tapped the uncovered part 354x26`);
    expect(tapText(PRIORITY, result)).toBe(
      `Tapped ${PRIORITY} at (201,767) — its centre (201,780) is under ${CONTINUE}, drawn over it; tapped the uncovered part 354x26`,
    );
  });

  it('a pinned footer\'s text inside a row, after it in idb\'s flat list: a cover — the tap moves off it, never onto the footer', async () => {
    const fake = new FakeAdapter(
      {
        s: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 0, height: 0 },
          flatList: true,
          children: [
            node({ role: 'other', label: 'app', rect: { x: 0, y: 0, width: 402, height: 874 } }),
            node({ role: 'button', identifier: 'row', label: 'Row', rect: { x: 0, y: 760, width: 402, height: 60 } }),
            node({ role: 'text', label: 'Total 100 EUR', rect: { x: 16, y: 785, width: 200, height: 30 } }),
          ],
        }),
      },
      's',
    );
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    const result = await tapElement(fake, 'id:row', OPTS);
    expect(fake.tapPoints).toEqual([{ x: 201, y: 773 }]);
    expect(result.moved).toBe('at (201,773) — its centre (201,790) is under text "Total 100 EUR" (16,785 200x30), drawn over it; tapped the uncovered part 402x25');
  });

  it('the fill\'s focus tap goes through the same check: refused before anything is tapped or typed; moved, the note says where it focused', async () => {
    const refused = swiftForm();
    refused.live().children[3].role = 'textfield';
    await expect(fillField(refused, PRIORITY, 'x', OPTS)).rejects.toBeInstanceOf(CoveredRefusal);
    expect([refused.tapPoints, refused.typed]).toEqual([[], []]);
    const moved = swiftForm(754);
    moved.live().children[3].role = 'textfield';
    const result = await fillField(moved, PRIORITY, 'x', OPTS);
    expect(moved.tapPoints).toEqual([{ x: 201, y: 767 }]);
    expect(result.note).toBe(`focus tap at (201,767) — its centre (201,780) is under ${CONTINUE}, drawn over it; tapped the uncovered part 354x26`);
  });

  it('idb, value_date_select under the lifted CONTINUE — refused naming it, and no "part that shows" inside the keyboard band (its strip 589–596 lies under the band, top 589)', async () => {
    const tree = parseIdbDescribeAll(JSON.stringify(JSON.parse(await readFile(new URL('../fixtures/idb-swift-form-number-pad.json', import.meta.url), 'utf8')).elements));
    const fake = new FakeAdapter({ form: tree }, 'form');
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    await expect(tapElement(fake, 'id:swift_payment.form.value_date_select', OPTS)).rejects.toThrow(
      'id:swift_payment.form.value_date_select is under button "Continue to summary" (24,512 354x44, reaching 24,512 354x77) at its centre (201,571), drawn over it; nothing of it shows above the soft keyboard — scroll_until it first; nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
  });

  it('idb, D2: a row whose centre (201,591) lies in the number pad\'s 589–596 strip, under no key, is UNDER THE KEYBOARD — refused with the keyboard\'s remedy, nothing tapped (it was tapped at its centre, on the keyboard); a key itself (`5`) is the keyboard\'s own UI and is tapped', async () => {
    const tree = parseIdbDescribeAll(JSON.stringify(JSON.parse(await readFile(new URL('../fixtures/idb-swift-form-number-pad.json', import.meta.url), 'utf8')).elements));
    tree.children.find((n) => n.identifier === 'swift_payment.form.value_date_select')!.rect = { x: 24, y: 565, width: 354, height: 52 };
    const fake = new FakeAdapter({ form: tree }, 'form');
    fake.keyboard = undefined;
    fake.keyboardAdvice = 'tap the title';
    fake.viewportSize = { width: 402, height: 874 };
    const refused = tapElement(fake, 'id:swift_payment.form.value_date_select', OPTS);
    await expect(refused).rejects.toBeInstanceOf(CoveredRefusal);
    await expect(refused).rejects.toThrow(
      'id:swift_payment.form.value_date_select is under the soft keyboard: its centre (201,591) lies below the keyboard\'s top edge at y 589, where a tap presses the keyboard — ' +
        'scroll_until it first, or hide the keyboard (tap a neutral element such as the screen title — a tap: step in a flow); this adapter cannot hide it on its own (tap the title); nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
    // Sent to the key's centre (the fake has no reaction scripted for a key, and says so — the tap was not refused).
    await expect(tapElement(fake, 'text:"5"', OPTS)).rejects.toThrow('FakeAdapter: nothing tappable at (204,677)');
  });

  it('idb, a strip of the band with no key listed over it (the number pad\'s keys 30 pt lower — a suggestion bar\'s shape; synthetic): a row under the lifted CONTINUE is never tapped inside the band — refused; with no background in the tree (an app\'s PIN pad\'s shape) nothing is lifted and the row is tapped at its centre', async () => {
    const tree = parseIdbDescribeAll(JSON.stringify(JSON.parse(await readFile(new URL('../fixtures/idb-swift-form-number-pad.json', import.meta.url), 'utf8')).elements));
    for (const n of tree.children) if (n.role === 'button' && n.rect.y >= 596) n.rect = { ...n.rect, y: n.rect.y + 30 };
    tree.children.splice(tree.children.findIndex((n) => n.identifier === 'swift_payment.form.continue_button'), 0, node({ role: 'button', identifier: 'fees', label: 'Fees', rect: { x: 24, y: 540, width: 354, height: 80 } }));
    const fake = new FakeAdapter({ form: tree }, 'form');
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    await expect(tapElement(fake, 'id:fees', OPTS)).rejects.toThrow('id:fees is under button "Continue to summary" (24,512 354x44, reaching 24,512 354x77) at its centre (201,580), drawn over it; nothing of it shows above the soft keyboard — scroll_until it first; nothing was tapped');
    expect(fake.tapPoints).toEqual([]);
    tree.children.splice(tree.children.findIndex((n) => n.role === 'other' && n.rect.y === 589), 1);
    expect((await tapElement(fake, 'id:fees', OPTS)).moved).toBeUndefined();
    expect(fake.tapPoints).toEqual([{ x: 201, y: 580 }]);
  });

  it('idb, a row scrolled up under the top bar: BackButton and the title are tapped at their centres, and scroll_until stops on them', async () => {
    const tree = parseIdbDescribeAll(await readFile(new URL('../fixtures/idb-swift-form-continue.json', import.meta.url), 'utf8'));
    const debit = tree.children.find((n) => n.identifier === 'swift_payment.form.debit_select')!;
    debit.rect = { x: 24, y: 40, width: 354, height: 72 };
    tree.children.find((n) => n.role === 'textfield')!.rect.y = 27;
    const fake = new FakeAdapter({ form: tree }, 'form');
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    const scrolled = await scrollUntilVisible(fake, 'text:"SWIFT PAYMENT"', { eyes: NO_EYES, maxSwipes: 0, settleMs: 0 });
    expect(scrolled).toEqual({ swipes: 0, visible: 1, clipped: [] });
    for (const selector of ['text:"BackButton"', 'text:"SWIFT PAYMENT"']) expect(await tapElement(fake, selector, OPTS)).toEqual({ note: undefined, keyboardHidden: undefined, moved: undefined });
    expect(fake.tapPoints).toEqual([{ x: 44, y: 84 }, { x: 201, y: 84 }]);
    // …and the pinned CONTINUE bar over priority_select is still refused, as measured.
    await expect(tapElement(fake, PRIORITY, OPTS)).rejects.toBeInstanceOf(CoveredRefusal);
  });

  it('WDA, a React Native view whose texts it lists as the view\'s siblings (tests/fixtures/wda-source-rn-myport.json): scroll_until stops on placeholder_screen and the tap lands on its centre', async () => {
    const tree = parseWdaSource(await readFile(new URL('../fixtures/wda-source-rn-myport.json', import.meta.url), 'utf8'));
    const fake = new FakeAdapter({ rn: tree }, 'rn');
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    const banner = { role: 'container', label: '!, Open debugger to view warnings.', identifier: null, rect: { x: 10, y: 787, width: 382, height: 49 } };
    expect(await scrollUntilVisible(fake, 'id:placeholder_screen', { eyes: NO_EYES, maxSwipes: 0, settleMs: 0 })).toEqual({ swipes: 0, visible: 1, clipped: [], covered: { by: banner, shows: expect.closeTo(0.915, 3) } });
    // `fully` is kept off by the dev build's warning banner at the bottom — a real cover — never by the screen's own text.
    // Neither lies in a scroll view (the screen-sized placeholder, LogBox's banner beside it): stopped before any swipe (D87).
    await expect(scrollUntilVisible(fake, 'id:placeholder_screen', { eyes: NO_EYES, maxSwipes: 0, settleMs: 0, fully: true })).rejects.toThrow(
      `element is in the viewport but under container "!, Open debugger to view warnings." (10,787 382x49), drawn over it — 91% of it shows; no swipe was sent — ${bothPinnedRemedyText('touch')}`,
    );
    expect(await tapElement(fake, 'id:placeholder_screen', OPTS)).toEqual({ note: undefined, keyboardHidden: undefined, moved: undefined });
    expect(fake.tapPoints).toEqual([{ x: 201, y: 495 }]);
  });

  it('after the keyboard guard tapped a dismissal: the refusal says what was sent first', async () => {
    const fake = iosLoginFake({
      onTap: (id, self) => {
        if (id !== 'login_title') return;
        dropBand(self.live());
        self.live().children.push(node({ role: 'button', label: 'Pay', identifier: 'pay_bar', rect: { x: 0, y: 540, width: 402, height: 80 } }));
      },
    });
    fake.viewportSize = { width: 402, height: 874 };
    const error = await tapElement(fake, 'id:login_submit', { ...OPTS, dismissals: [{ kind: 'tap', target: { id: 'login_title' } }] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CoveredRefusal);
    expect((error as Error).message).toBe(
      'id:login_submit was not tapped: after id:"login_title" was tapped at (201,303) to hide the soft keyboard, it is under button "Pay" (0,540 402x80) ' +
        `at its centre (107,571), drawn over it; nothing of it shows — ${bothPinnedRemedyText('touch')}`,
    );
    expect(fake.taps).toEqual(['login_title']);
  });

  it('after the keyboard guard tapped a dismissal: a cut-sliver refusal says what was sent first, too', async () => {
    // The tap hides the keyboard, and the layout leaves login_submit cut to 141x23 at its scroll view's bottom (570), its label running into the cut.
    const fake = iosLoginFake({
      onTap: (id, self) => {
        if (id !== 'login_title') return;
        dropBand(self.live());
        const live = self.live();
        live.children = live.children.filter((n) => n.identifier !== 'login_submit');
        const submit = node({ role: 'button', identifier: 'login_submit', rect: { x: 36, y: 547, width: 141, height: 23 }, children: [node({ role: 'text', label: 'Log in', rect: { x: 36, y: 559, width: 141, height: 11 } })] });
        live.children.push({ ...node({ role: 'scrollable', rect: { x: 0, y: 300, width: 402, height: 270 }, children: [submit] }), clipsDescendants: true });
      },
    });
    fake.viewportSize = { width: 402, height: 874 };
    const error = await tapElement(fake, 'id:login_submit', { ...OPTS, dismissals: [{ kind: 'tap', target: { id: 'login_title' } }] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClippedRefusal);
    expect((error as Error).message).toBe(
      'id:login_submit was not tapped: after id:"login_title" was tapped at (201,303) to hide the soft keyboard, it is cut at its scroll container\'s bottom edge ' +
        '(container 0,300 402x270); only a 141x23 part of it shows, 23 deep across that edge, under the 24 a tap needs — scroll_until it first ' +
        '(if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates)',
    );
    expect(fake.taps).toEqual(['login_title']);
  });

  /** Android (1080x2220, the oracle): a 300-px row whose top 200 px lie under a bar laid after its list — its centre (540,1250) on the bar, a 100-px strip below. */
  const androidSheet = (band?: number) => {
    const fake = new FakeAdapter(
      {
        s: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 1080, height: 2220 },
          children: [
            node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, clipsDescendants: true, children: [node({ role: 'button', identifier: 'row', rect: { x: 0, y: 1100, width: 1080, height: 300 } })] }),
            node({ role: 'button', label: 'Next', identifier: 'next', rect: { x: 0, y: 1100, width: 1080, height: 200 } }),
          ],
        }),
      },
      's',
    );
    fake.attachKeyboard(band === undefined ? { state: 'hidden' } : { state: 'shown', frame: { x: 0, y: band, width: 1080, height: 2220 - band } }, 'shown');
    return fake;
  };

  it('a piece above the keyboard band large enough: tapped there, and the result says it was above the soft keyboard', async () => {
    // The keyboard up from y 1380, clear of the centre (540,1250): the strip 1300–1380 (80 px, over the 65 minimum) is the piece.
    const up = androidSheet(1380);
    const result = await tapElement(up, 'id:row', OPTS);
    expect(up.tapPoints).toEqual([{ x: 540, y: 1340 }]);
    expect(result.moved).toBe('at (540,1340) — its centre (540,1250) is under button "Next" (0,1100 1080x200), drawn over it; tapped the uncovered part 1080x80 above the soft keyboard');
  });

  it('the keyboard is no cover node, but a piece under its band is not tapped: the band is read again only when the centre is covered, and cut away', async () => {
    const hidden = androidSheet();
    const events = recorded(hidden);
    const result = await tapElement(hidden, 'id:row', OPTS);
    expect(hidden.tapPoints).toEqual([{ x: 540, y: 1350 }]); // the strip's centre
    expect(events).toEqual(['read', 'read', 'keyboard?', 'tap:540,1350']); // the opening reading, asked again: nothing more on a hidden keyboard
    expect(result.moved).toBe('at (540,1350) — its centre (540,1250) is under button "Next" (0,1100 1080x200), drawn over it; tapped the uncovered part 1080x100');
    // The keyboard up from y 1350 — clear of the centre, so the guard lets it be — leaves 50 px of the strip: under the
    // 65-px minimum, refused; the band and the input method's word read once each.
    const up = androidSheet(1350);
    const upEvents = recorded(up);
    await expect(tapElement(up, 'id:row', OPTS)).rejects.toThrow(
      'id:row is under button "Next" (0,1100 1080x200) at its centre (540,1250), drawn over it; only a 1080x50 part of it shows above the soft keyboard, under the 65x65 a tap may be moved to',
    );
    expect(upEvents).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?']);
    // A witness that denies the band: not cut — the strip is tapped whole, as with no keyboard.
    const stale = androidSheet(1350);
    stale.attachedKeyboard.witnessAnswers.current = 'hidden';
    await tapElement(stale, 'id:row', OPTS);
    expect(stale.tapPoints).toEqual([{ x: 540, y: 1350 }]);
  });
});

/**
 * A Compose `Button`'s label under its own unlabelled clickable `button`, and a list row's label node under its avatar's
 * text (docs/bugs/2026-10-09-android-compose-button-text-refused-as-under-its-own-button.md, a regression of round 5's
 * C3): at 86eb42d these calls returned `Tapped text:"LOGIN"` and stopped `fully: true` on the row; at dd50327 the tap was
 * refused, `scroll_until` called the screen a layout defect, and `fully` never stopped.
 */
describe('a Compose label under its own control (2026-10-09)', () => {
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 };
  const compose = (xml: string) => {
    const fake = new FakeAdapter({ s: parseDump(xml) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    return fake;
  };

  it.each([
    // One integration case; the other labels and snapshots are rows of tests/ui-tree/standing.test.ts.
    ['LOGIN', COMPOSE.login, { x: 540, y: 1463 }],
  ])('tap text:"%s" presses the button at the text\'s centre, nothing said', async (label, xml, centre) => {
    const fake = compose(xml);
    expect(await tapElement(fake, `text:"${label}"`, OPTS)).toEqual({ note: undefined, keyboardHidden: undefined, moved: undefined });
    expect(fake.tapPoints).toEqual([centre]);
  });

  it('Account Detail: `fully: true` stops on a row\'s label node with its avatar on it, no stroke spent; a row under the tab bar\'s host is still not tapped there', async () => {
    const fake = compose(COMPOSE.accountDetail);
    const label = 'label:"Loan repayment, 17.12.2025, +493.00 EUR"';
    expect(await scrollUntilVisible(fake, label, { eyes: NO_EYES, maxSwipes: 2, settleMs: 0, fully: true })).toEqual({ swipes: 0, visible: 1, clipped: [] });
    expect(fake.swipes).toEqual([]);
    const under = await tapElement(fake, 'label:"Card payment, 15.12.2025, -12.00 EUR"', OPTS).catch((e: unknown) => e);
    expect(under).toBeInstanceOf(CoveredRefusal);
    expect(fake.tapPoints).toEqual([]);
  });

  /** A fake on one screen of the round-5 ui_snapshots (tests/fixtures/android-ui-snapshot-compose.json); its taps recorded by point (the snapshot's Compose nodes carry no ids for the fake to hit). */
  const snapshot = async (screen: string) => {
    const { screens } = JSON.parse(await readFile(new URL('../fixtures/android-ui-snapshot-compose.json', import.meta.url), 'utf8')) as { screens: Record<string, UiNode> };
    // The root marked as the parser marks every uiautomator root since the snapshots were taken (types.ts#UiNode.paddedTouchTargets).
    const fake = new FakeAdapter({ s: { ...screens[screen], paddedTouchTargets: true } }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.tap = async (x, y) => {
      fake.tapPoints.push({ x, y });
    };
    return fake;
  };

  it('the real Account Detail snapshot (one integration case; the other snapshots are rows of tests/ui-tree/standing.test.ts): a row\'s label node clear of the tab bar is fully visible after 0 swipes; the row cut at the tab bar\'s top is tapped at its title\'s centre', async () => {
    const fake = await snapshot('accountDetail');
    expect(await scrollUntilVisible(fake, 'label:"Loan repayment, 04.01.2026, +91.00 EUR"', { eyes: NO_EYES, maxSwipes: 2, settleMs: 0, fully: true })).toEqual({ swipes: 0, visible: 1, clipped: [] });
    expect(await tapElement(fake, 'text:"+493"', OPTS)).toEqual({ note: undefined, keyboardHidden: undefined, moved: undefined });
    expect([fake.tapPoints, fake.swipes]).toEqual([[{ x: 782, y: 1836 }], []]);
  });

  it('a classic View\'s pinned CTA over a text in the same layout stays a cover: tap text:"Forgot password?" is refused, never pressing LOG IN; scroll_until to the terms under CONTINUE stops before any swipe, no scroll advised — neither lies in a scroll view (D87)', async () => {
    const login = compose(CLASSIC_VIEWS.loginImeUp);
    await expect(tapElement(login, 'text:"Forgot password?"', OPTS)).rejects.toBeInstanceOf(CoveredRefusal);
    expect(login.tapPoints).toEqual([]);
    const terms = compose(CLASSIC_VIEWS.terms);
    await expect(scrollUntilVisible(terms, 'text:"By continuing you accept the terms"', { eyes: NO_EYES, maxSwipes: 2, settleMs: 0 })).rejects.toThrow(
      /^scroll_until .* stopped before any swipe — .*under button "CONTINUE" \(40,1960 1000x130\) at its centre \(540,2015\), drawn over it — 0% of it shows; no swipe was sent — no scroll moves it out from under that: neither lies in a scroll view — /,
    );
  });
});

describe('a tap target cut to a sliver at its scroll container\'s edge (2026-10-10)', () => {
  // docs/bugs/2026-10-09-android-tap-on-a-sliver-at-scroll-container-edge-reports-tapped-and-does-nothing.md, owner decision: refuse.
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 };
  const TOGGLE = 'id:swift_payment.form.details_toggle';
  /** mp-native's SWIFT form on the Pixel_3a as measured: the form's scroller `0,242 1080x1736` (bottom 1978), `inside` in it, the CONTINUE bar below it. */
  const swiftForm = (...inside: UiNode[]) => {
    const fake = new FakeAdapter(
      {
        s: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 1080, height: 2220 },
          children: [
            node({ role: 'container', clipsDescendants: true, rect: { x: 0, y: 242, width: 1080, height: 1736 }, children: inside }),
            node({ role: 'button', label: 'CONTINUE', identifier: 'swift_payment.form.continue_button', rect: { x: 66, y: 1979, width: 948, height: 132 } }),
          ],
        }),
      },
      's',
    );
    fake.viewportSize = { width: 1080, height: 2220 };
    return fake;
  };
  /** The "Payment details" toggle (a FiSectionHeadline, 132 px whole) at `y`, `height` of it showing, its button 12 px below its top and cut with it. */
  const toggle = (y: number, height: number) =>
    node({
      role: 'container',
      identifier: 'swift_payment.form.details_toggle',
      rect: { x: 66, y, width: 948, height },
      children: [node({ role: 'button', rect: { x: 66, y: y + 12, width: 948, height: Math.min(108, 1978 - (y + 12)) } })],
    });

  it('the measured sliver, 66,1924 948x55 on the form\'s bottom edge, its button 66,1936 948x42 running into it: refused, nothing tapped', async () => {
    const fake = swiftForm(toggle(1924, 55));
    const error = await tapElement(fake, TOGGLE, OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClippedRefusal);
    expect((error as Error).message).toBe(
      `${TOGGLE} is cut at its scroll container's bottom edge (container 0,242 1080x1736); only a 948x55 part of it shows, ` +
        '55 deep across that edge, under the 65 a tap needs — scroll_until it first' +
        ' (if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates); nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
  });

  /** The toggle as dumped at 35d5997 (the device check's re-run): its leaf label, a chevron, its button. */
  const dumpedToggle = (y: number, height: number) => {
    const cut = (top: number, h: number) => ({ x: 66, y: top, width: 948, height: Math.min(h, 1978 - top) });
    return node({
      role: 'container',
      identifier: 'swift_payment.form.details_toggle',
      rect: { x: 66, y, width: 948, height },
      children: [
        node({ role: 'other', label: 'Payment details', rect: cut(y + 12, 108) }),
        node({ role: 'other', identifier: 'chevron', rect: { x: 926, y: y + 31, width: 88, height: Math.min(66, 1978 - (y + 31)) } }),
        node({ role: 'button', rect: cut(y + 12, 108) }),
      ],
    });
  };

  it('the cut toggle\'s leaf label "Payment details" 66,1936 948x42, flush with the edge the toggle is a sliver at (on the device a tap at (540,1957) expanded nothing): refused like its toggle, naming it', async () => {
    const fake = swiftForm(dumpedToggle(1924, 55));
    const error = await tapElement(fake, 'label:"Payment details"', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClippedRefusal);
    expect((error as Error).message).toBe(
      'label:"Payment details" is cut at its scroll container\'s bottom edge (container 0,242 1080x1736), as is the 66,1924 948x55 it lies in; ' +
        'only a 948x42 part of it shows, 42 deep across that edge, under the 65 a tap needs — scroll_until it first' +
        ' (if what it lies in is whole and only its content runs to that edge, no scroll shows more: tap something in it that lies clear of that edge, or tap by coordinates); nothing was tapped',
    );
    await expect(tapElement(fake, 'id:chevron', OPTS)).rejects.toBeInstanceOf(ClippedRefusal);
    expect(fake.tapPoints).toEqual([]);
  });

  it('a classic-View row cut to 33 px at the list\'s TOP whose texts were dumped inverted (SETTINGS_ROW_SLIVER) — their clippedOut is the evidence: refused, nothing tapped', async () => {
    const fake = new FakeAdapter({ s: parseDump(SETTINGS_ROW_SLIVER) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    await expect(tapElement(fake, 'id:apps_row', OPTS)).rejects.toThrow(
      "id:apps_row is cut at its scroll container's top edge (container 0,297 1080x1857); only a 1080x33 part of it shows, 33 deep across that edge, under the 65 a tap needs — scroll_until it with direction: up first",
    );
    expect(fake.tapPoints).toEqual([]);
  });

  it('cut at the top, or at a side: the remedy names the direction the rest lies in', async () => {
    const top = swiftForm(node({ role: 'container', identifier: 'row', rect: { x: 66, y: 242, width: 948, height: 40 }, children: [node({ role: 'button', rect: { x: 66, y: 242, width: 948, height: 30 } })] }));
    await expect(tapElement(top, 'id:row', OPTS)).rejects.toThrow(/cut at its scroll container's top edge .* 40 deep across that edge, under the 65 a tap needs — scroll_until it with direction: up first \(if it is whole .*, or tap by coordinates\); nothing was tapped$/);
    const side = swiftForm(node({ role: 'container', identifier: 'card', rect: { x: 1030, y: 900, width: 50, height: 300 }, children: [node({ role: 'image', rect: { x: 1040, y: 950, width: 200, height: 40 } })] }));
    await expect(tapElement(side, 'id:card', OPTS)).rejects.toThrow(/cut at its scroll container's right edge .* 50 deep across that edge, under the 65 a tap needs — scroll_until it with direction: right first \(if it is whole .*, or tap by coordinates\); nothing was tapped$/);
    expect([top.tapPoints, side.tapPoints]).toEqual([[], []]);
  });

  it('the fill\'s focus tap goes through the same rule: refused before anything is tapped or typed', async () => {
    const fake = swiftForm(
      node({
        role: 'textfield',
        identifier: 'payee',
        rect: { x: 66, y: 1940, width: 948, height: 38 },
        children: [node({ role: 'text', label: 'Payee', rect: { x: 100, y: 1950, width: 300, height: 28 } })],
      }),
    );
    await expect(fillField(fake, 'id:payee', 'x', OPTS)).rejects.toBeInstanceOf(ClippedRefusal);
    expect([fake.tapPoints, fake.typed]).toEqual([[], []]);
  });
});

describe('a selector that matched only 0×0 nodes: the never-found timeout says so (2026-10-08)', () => {
  // idb reports a node scrolled ABOVE the top of a scroll view as 0×0; the
  // zero-area rule skips it, and the wait read "to appear" for a node the
  // snapshot showed.
  const scrolledAbove = () => {
    resetLayout();
    return new FakeAdapter({ s: screen(node({ role: 'textfield', identifier: 'iban', rect: { x: 0, y: 0, width: 0, height: 0 } })) }, 's');
  };
  const HINT = '\n  (it matched only 0×0 nodes (scrolled off screen, or collapsed) — if it is in a scroll view, scroll_until it first)';

  it('resolveSettled (tap, type_text, a flow tap:/fill:): still ElementNotFoundError, the hint beneath the headline', async () => {
    const error = await resolveSettled(scrolledAbove(), 'id:iban', { ...REFUSE, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element id:iban to appear${HINT}`);
  });

  it('resolvePresent (the optional tap\'s presence check): the same', async () => {
    const error = await resolvePresent(scrolledAbove(), { id: 'iban' }, { ...FIRST, timeoutMs: 0, pollMs: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(`Timed out after 0ms waiting for element id:"iban" to appear${HINT}`);
  });

  it('only the LAST read counts: a 0×0 node that left before the deadline is plain absence, no hint', async () => {
    const fake = scrolledAbove();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++ === 0 ? real() : rendered());
    const error = await resolveSettled(fake, 'id:iban', { ...REFUSE, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect((error as Error).message).toBe('Timed out after 20ms waiting for element id:iban to appear');
  });

  it('Android nodes dumped clipped out of their scroll container (UiNode.clippedOut, 2026-10-09): the hint names the side and the way back; sides that disagree name both and no direction; one plain 0×0 match among them keeps the 0×0 hint', async () => {
    const zero = (clippedOut?: 'top' | 'bottom') => node({ role: 'text', label: 'Apps', rect: { x: 198, y: clippedOut === 'bottom' ? 2220 : 297, width: 126, height: 0 }, ...(clippedOut && { clippedOut }) });
    const hint = async (...matches: UiNode[]) => {
      resetLayout();
      const error = await resolveSettled(new FakeAdapter({ s: screen(...matches) }, 's'), 'text:"Apps"', { ...REFUSE, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
      return (error as Error).message.split('\n')[1];
    };
    expect(await hint(zero('bottom'))).toBe('  (it matched only nodes clipped out below its scroll container (scrolled past it) — scroll_until it with direction: "down" first)');
    expect(await hint(zero('top'), zero('bottom'))).toBe('  (it matched only nodes clipped out above or below its scroll container — scroll_until it first)');
    expect(await hint(zero('top'), zero())).toBe(HINT.slice(1));
  });

  it('a last read that FAILED drops the hint: the read error is the story', async () => {
    const fake = scrolledAbove();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (reads++ === 0) return real();
      throw new Error('device offline');
    };
    const error = await resolveSettled(fake, 'id:iban', { ...REFUSE, timeoutMs: 20, pollMs: 2 }).catch((e: unknown) => e);
    expect((error as Error).message).toBe('Timed out after 20ms waiting for element id:iban to appear\n  (last UI tree read failed: device offline)');
  });
});

/**
 * The tap's and fill's wait on an id idb's read never lists says idb's dialect, as every not-found reply does
 * (ui-tree/miss.ts#missOf): the lab's UIKit table under idb lists no identifier on any element
 * (docs/bugs/2026-10-16-lab-ios-idb-lists-uikit-table-rows-without-their-identifier.md), and a SwiftUI large sheet
 * lists some but not the container's (docs/bugs/2026-10-06-wait-timeout-no-hint-for-ids-idb-cannot-see.md). The note
 * goes beneath the headline, and the absence carries the miss for an optional step's skip line.
 */
describe('a tap or fill by an id idb\'s read does not list: the timeout says idb\'s dialect', () => {
  const IOS = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
  const idbFake = async (cell: string) => {
    const fake = new FakeAdapter({ s: parseIdbDescribeAll(await readFile(new URL(`${cell}.idb.json`, IOS), 'utf8')) }, 's');
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    return fake;
  };
  const R = 'id:"lab.sheet-long-list.R"';
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 20, pollMs: 2 };

  it('tap, a read listing no identifier at all (sheet-long-list): ElementNotFoundError, the noIdListed note beneath, nothing tapped', async () => {
    const fake = await idbFake('sheet-long-list');
    const error = await tapElement(fake, R, OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    const miss = (error as ElementNotFoundError).miss;
    expect(miss).toEqual({ of: 'noIdListed', id: 'lab.sheet-long-list.R' });
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element ${R} to appear\n  (${missNote(miss)})`);
    expect(fake.tapPoints).toEqual([]);
  });

  it('tap, a read listing other ids (sheet-background): the unlisted-id note beneath, carried', async () => {
    const error = await tapElement(await idbFake('sheet-background'), 'id:"lab.sheet-background.nowhere"', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    const miss = (error as ElementNotFoundError).miss;
    expect(miss).toEqual({ of: 'idUnlisted', id: 'lab.sheet-background.nowhere' });
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element id:"lab.sheet-background.nowhere" to appear\n  (${missNote(miss)})`);
  });

  it('fill, by the same wait: the same note and miss', async () => {
    const error = await fillField(await idbFake('sheet-long-list-short'), 'id:"lab.sheet-long-list-short.R"', 'x', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as ElementNotFoundError).miss).toEqual({ of: 'noIdListed', id: 'lab.sheet-long-list-short.R' });
    expect((error as Error).message.split('\n')[1]).toBe(`  (${missNote({ of: 'noIdListed', id: 'lab.sheet-long-list-short.R' })})`);
  });

  it('resolvePresent (the optional tap\'s presence check): the same', async () => {
    const error = await resolvePresent(await idbFake('sheet-long-list'), { id: 'lab.sheet-long-list.R' }, OPTS).catch((e: unknown) => e);
    expect((error as ElementNotFoundError).miss).toEqual({ of: 'noIdListed', id: 'lab.sheet-long-list.R' });
  });
});

/**
 * D32 K1: idb lists nothing beneath the soft keyboard, so a tap or fill on a field under it waits and ends "not found".
 * Where the keys are read up by shape (draw-order.ts#keyboardBandTop, idb's band: the lab's form-keyboard capture, its
 * band's top at y 590), the timeout names the soft keyboard and the way out first, in one short line — how to hide it,
 * never the adapter's long advice — then idb's reasons. A tree with no band gets idb's reasons alone.
 */
describe('a tap or fill that misses under idb with the soft keyboard read up: the timeout names the keyboard', () => {
  const IOS = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 20, pollMs: 2 };
  /** The keyboard band's background in the capture (`other 0,590 402x284`), which makes the keys a band. */
  const isBand = (e: { frame: Rect; role: string }) => e.frame.x === 0 && e.frame.y === 590 && e.frame.width === 402 && e.frame.height === 284;
  const fakeOf = async (cell: string, { band = true, extra = [] as object[] } = {}) => {
    const raw = JSON.parse(await readFile(new URL(`${cell}.idb.json`, IOS), 'utf8')) as { frame: Rect; role: string }[];
    const listed = band ? raw : raw.filter((e) => !isBand(e));
    const fake = new FakeAdapter({ s: parseIdbDescribeAll(JSON.stringify([listed[0], ...extra, ...listed.slice(1)])) }, 's');
    fake.keyboard = undefined;
    fake.keyboardAdvice = 'ADVICE';
    fake.viewportSize = { width: 402, height: 874 };
    return fake;
  };
  const KEYBOARD =
    '  (the soft keyboard is up (its top edge at y 590) and idb lists nothing beneath it, so the element may lie there — ' +
    'tap a neutral element such as the screen title to hide it, then try again)';
  const VS = 'id:"lab.form-keyboard.vs"';
  const VS_MISS = { of: 'idUnlisted', id: 'lab.form-keyboard.vs' } as const;

  it('tap by an id under the keys (form-keyboard vs): the keyboard and its remedy first, then idb\'s reasons; nothing tapped', async () => {
    const fake = await fakeOf('form-keyboard');
    const error = await tapElement(fake, VS, OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as ElementNotFoundError).miss).toEqual(VS_MISS);
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element ${VS} to appear\n${KEYBOARD}\n  (${missNote(VS_MISS)})`);
    expect(fake.tapPoints).toEqual([]);
  });

  it('tap by a text no read lists (no idb reasons to say): the keyboard alone beneath the headline', async () => {
    const error = await tapElement(await fakeOf('form-keyboard'), 'text:"Nowhere"', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element text:"Nowhere" to appear\n${KEYBOARD}`);
  });

  it('fill, by the same wait: the same reply', async () => {
    const error = await fillField(await fakeOf('form-keyboard'), VS, 'x', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element ${VS} to appear\n${KEYBOARD}\n  (${missNote(VS_MISS)})`);
  });

  it('the same tree with the band\'s background dropped (no keyboard read up): the plain timeout, no keyboard line — tap and fill', async () => {
    const today = `Timed out after 20ms waiting for element ${VS} to appear\n  (${missNote(VS_MISS)})`;
    const tapped = await tapElement(await fakeOf('form-keyboard', { band: false }), VS, OPTS).catch((e: unknown) => e);
    expect((tapped as Error).message).toBe(today);
    const filled = await fillField(await fakeOf('form-keyboard', { band: false }), VS, 'x', OPTS).catch((e: unknown) => e);
    expect((filled as Error).message).toBe(today);
    const text = await tapElement(await fakeOf('form-keyboard', { band: false }), 'text:"Nowhere"', OPTS).catch((e: unknown) => e);
    expect((text as Error).message).toBe('Timed out after 20ms waiting for element text:"Nowhere" to appear');
  });

  it('the band up, then the last read FAILED: the read error alone beneath the headline, no keyboard line (the fresher fact)', async () => {
    const fake = await fakeOf('form-keyboard');
    const real = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      if (reads++ === 0) return real();
      throw new Error('device offline');
    };
    const error = await tapElement(fake, VS, OPTS).catch((e: unknown) => e);
    expect(reads).toBeGreaterThan(1);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element ${VS} to appear\n  (last UI tree read failed: device offline)`);
  });

  it('a target matched only at 0×0 with the keys up (`zeroArea`: it IS in the tree): the 0×0 note alone, no keyboard line', async () => {
    const zero = { AXLabel: 'Zero', AXUniqueId: 'lab.form-keyboard.zero', type: 'StaticText', role: 'AXStaticText', frame: { x: 20, y: 136, width: 0, height: 0 }, AXFrame: '{{20, 136}, {0, 0}}', enabled: true, traits: ['StaticText'], custom_actions: [] };
    const error = await tapElement(await fakeOf('form-keyboard', { extra: [zero] }), 'id:"lab.form-keyboard.zero"', OPTS).catch((e: unknown) => e);
    const miss = (error as ElementNotFoundError).miss;
    expect(miss.of).toBe('zeroArea');
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element id:"lab.form-keyboard.zero" to appear\n  (${missNote(miss)})`);
  });

  it('a BARE last read with the band read up (`bare`: it decided nothing, the keyboard included): the bare note alone, no keyboard line', async () => {
    // Synthetic: the capture's root and band background, with two UNLABELLED keys tiling a row before it — the band's
    // shape (soft-keyboard.ts#flatListKeyboardBand) with no content, so the read is bare (bare-tree.ts#isBareTree).
    const raw = JSON.parse(await readFile(new URL('form-keyboard.idb.json', IOS), 'utf8')) as { frame: Rect; role: string }[];
    const key = (x: number) => ({ ...raw[47], frame: { x, y: 597, width: 39, height: 54 }, AXFrame: `{{${x}, 597}, {39, 54}}` });
    const fake = new FakeAdapter({ s: parseIdbDescribeAll(JSON.stringify([raw[0], key(5), key(44), raw[47]])) }, 's');
    fake.keyboard = undefined;
    fake.keyboardAdvice = 'ADVICE';
    fake.viewportSize = { width: 402, height: 874 };
    const error = await tapElement(fake, VS, OPTS).catch((e: unknown) => e);
    const miss = missCarried(error);
    expect(miss?.of).toBe('bare');
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(`Timed out after 20ms waiting for element ${VS} to appear\n  (${missNote(miss!)})`);
  });

  it('a tree source that lists beneath the keyboard (WDA, the same screen): no keyboard line', async () => {
    const fake = new FakeAdapter({ s: parseWdaSource(await readFile(new URL('../fixtures/wda-capture-lab-form-keyboard.json', import.meta.url), 'utf8')) }, 's');
    fake.keyboard = undefined;
    fake.keyboardAdvice = 'ADVICE';
    fake.viewportSize = { width: 402, height: 874 };
    const error = await tapElement(fake, 'id:"lab.form-keyboard.nowhere"', OPTS).catch((e: unknown) => e);
    expect((error as Error).message).toBe('Timed out after 20ms waiting for element id:"lab.form-keyboard.nowhere" to appear');
  });
});

/** Review of the off-screen refusal (2026-10-08): the probes it measured the first cut against. */
describe('the off-screen rule (2026-10-08)', () => {
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 };
  /** An iOS fake whose device reports `device` and whose tree is `tree` (idb: a rectless root unless the test gives it a rect). */
  const ios = (tree: UiNode, device: { width: number; height: number }) => {
    const fake = new FakeAdapter({ s: tree }, 's');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = device;
    return fake;
  };
  const idbRoot = (...children: UiNode[]) => node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, children });
  const PORTRAIT = { width: 402, height: 874 };

  describe('a turn suggested but witnessed by no window refuses only a point outside the screen BOTH ways up', () => {
    // Probe A: an idb landscape tree whose Application window a carousel card
    // straddling the right edge makes unreliable — the box is not turned.
    const landscapeWithCard = (...extra: UiNode[]) =>
      idbRoot(
        node({
          role: 'other',
          rect: { x: 0, y: 0, width: 874, height: 402 },
          children: [
            node({ role: 'button', identifier: 'right_btn', rect: { x: 700, y: 100, width: 100, height: 40 } }),
            node({ role: 'other', identifier: 'card', rect: { x: 820, y: 50, width: 300, height: 200 } }),
            ...extra,
          ],
        }),
      );

    it('the measured case on an unwitnessed screen: below the fold either way up — still refused, and says it judged both ways', async () => {
      const fake = ios(landscapeWithCard(node({ role: 'text', identifier: 'street', rect: { x: 42, y: 885, width: 103, height: 20 } })), PORTRAIT);
      await expect(tapElement(fake, 'id:street', OPTS)).rejects.toThrow(
        'id:street is off screen at (94,895) on a 402x874 screen either way up (rect 42,885 103x20) — scroll_until it first; nothing was tapped',
      );
      expect(fake.tapPoints).toEqual([]);
    });

  });

  describe('the memoized screen size is read again before a refusal', () => {
    /** A device whose memo holds `stale` until a fresh read, which answers `now`. */
    const folding = (tree: UiNode, stale: { width: number; height: number }, now: { width: number; height: number }) => {
      const fake = new FakeAdapter({ s: tree }, 's');
      let memo = stale;
      const fresh: boolean[] = [];
      fake.viewport = async (o?: { fresh?: boolean }) => {
        fresh.push(o?.fresh === true);
        if (o?.fresh === true) memo = now;
        return memo;
      };
      return { fake, fresh };
    };

    it('an unfold the memo missed (1080x2400 kept, the tree 2208x1840) — re-read, then id:ok at (1600,1650) is TAPPED', async () => {
      const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 2208, height: 1840 }, children: [node({ role: 'button', identifier: 'ok', rect: { x: 1550, y: 1630, width: 100, height: 40 } })] });
      const { fake, fresh } = folding(tree, { width: 1080, height: 2400 }, { width: 2208, height: 1840 });
      await tapElement(fake, 'id:ok', OPTS);
      expect(fake.tapPoints).toEqual([{ x: 1600, y: 1650 }]);
      expect(fresh.filter(Boolean)).toHaveLength(1); // once, on the refusal path
    });

    it('the clear path never re-reads', async () => {
      const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2400 }, children: [node({ role: 'button', identifier: 'ok', rect: { x: 100, y: 100, width: 100, height: 40 } })] });
      const { fake, fresh } = folding(tree, { width: 1080, height: 2400 }, { width: 1, height: 1 });
      await tapElement(fake, 'id:ok', OPTS);
      expect(fresh.some(Boolean)).toBe(false);
    });

    it('still off after the re-read: refused, naming the size read again and the one it replaced', async () => {
      const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ role: 'button', identifier: 'ok', rect: { x: 100, y: 2500, width: 100, height: 40 } })] });
      const { fake } = folding(tree, { width: 1080, height: 2200 }, { width: 1080, height: 2400 });
      await expect(tapElement(fake, 'id:ok', OPTS)).rejects.toThrow(
        'id:ok is off screen at (150,2520) on a 1080x2400 screen (read again before refusing; it was 1080x2200) (rect 100,2500 100x40)',
      );
      expect(fake.tapPoints).toEqual([]);
    });
  });

  it('the in-tree guard handed the node back clear (the keyboard gone on the second look), nothing sent: the plain refusal', async () => {
    const fake = iosLoginFake();
    fake.viewportSize = PORTRAIT;
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (++reads === 3) {
        dropBand(fake.live());
        fake.live().children[2].rect = { x: 36, y: 900, width: 141, height: 48 };
      }
      return real();
    };
    await expect(tapElement(fake, 'id:login_submit', { ...OPTS, dismissals: [{ kind: 'tap', target: { id: 'login_title' } }] })).rejects.toThrow(
      /^id:login_submit is off screen at \(107,924\) on a 402x874 screen \(rect 36,900 141x48\) — scroll_until it first; nothing was tapped$/,
    );
    expect(fake.taps).toEqual([]);
  });

  describe('only a WINDOW\'s own sides suggest a turn (2026-10-08)', () => {

    it('a portrait idb tree with no window, a carousel walked to x 1500 — the walk suggests nothing: (450,100) refused, scroll_until swipes', async () => {
      const cells = [0, 300, 600, 900, 1200].map((x) => node({ role: 'cell', rect: { x, y: 80, width: 300, height: 40 } }));
      const rows = [200, 400, 600, 800].map((y) => node({ role: 'text', rect: { x: 0, y, width: 402, height: 40 } }));
      const fake = ios(idbRoot(...cells, ...rows, node({ role: 'button', identifier: 'item', rect: { x: 425, y: 80, width: 50, height: 40 } })), PORTRAIT);
      expect((await usableScreen(fake, { tree: await fake.uiTree() }))?.boxes).toEqual([{ x: 0, y: 0, width: 402, height: 874 }]);
      await expect(tapElement(fake, 'id:item', OPTS)).rejects.toThrow('id:item is off screen at (450,100) on a 402x874 screen (rect');
      await expect(scrollUntilVisible(fake, 'id:item', { eyes: NO_EYES, maxSwipes: 1, settleMs: 0 })).rejects.toThrow('never intersected the 402x874 viewport (last rect');
      expect(fake.swipes).toHaveLength(1);
    });

    it('a two-box failure under an applied keyboard cover names the screen above the keyboard, never "either way up"', async () => {
      const tree = idbRoot(
        node({
          role: 'other',
          rect: { x: 0, y: 0, width: 874, height: 402 },
          children: [node({ role: 'other', rect: { x: 820, y: 50, width: 300, height: 200 } }), node({ role: 'button', identifier: 'pay', rect: { x: 50, y: 1000, width: 100, height: 40 } })],
        }),
        bandNode({ x: 0, y: 250, width: 874, height: 152 }),
      );
      const fake = ios(tree, PORTRAIT);
      expect((await usableScreen(fake, { tree: await fake.uiTree() }))?.boxes).toHaveLength(2);
      const error = await scrollUntilVisible(fake, 'id:pay', { eyes: NO_EYES, maxSwipes: 0 }).catch((e: unknown) => e);
      expect((error as Error).message).toContain('never intersected the 402x250 screen above the soft keyboard over [0,250][874,402] (last rect');
    });
  });

  it('on a box no window witnessed (a walked width turns 393x852 to 852x393), scroll_until judges both ways up, as the tap does: y 600 is visible, and tapped', async () => {
    const rows = [0, 400, 800, 1200, 1600, 2000, 2400, 2950].map((y) => node({ role: 'text', rect: { x: 0, y, width: 852, height: 50 } }));
    const fake = ios(idbRoot(...rows, node({ role: 'button', identifier: 'go', rect: { x: 50, y: 580, width: 200, height: 40 } })), { width: 393, height: 852 });
    expect((await usableScreen(fake, { tree: await fake.uiTree() }))?.oriented).toEqual({ x: 0, y: 0, width: 852, height: 393 });
    expect(await scrollUntilVisible(fake, 'id:go', { eyes: NO_EYES, maxSwipes: 0 })).toEqual({ swipes: 0, visible: 1, clipped: [] });
    await tapElement(fake, 'id:go', OPTS);
    expect(fake.tapPoints).toEqual([{ x: 150, y: 600 }]);
    // Outside both ways up: still never intersected, and said so.
    fake.live().children[8].rect = { x: 50, y: 900, width: 200, height: 40 };
    await expect(scrollUntilVisible(fake, 'id:go', { eyes: NO_EYES, maxSwipes: 0 })).rejects.toThrow('element in tree but never intersected the 852x393 viewport either way up');
  });

  it('scroll_until judges on the tap\'s screen, turned in landscape (WDA root 874x402 on a 402x874 panel): y 500 is NOT visible', async () => {
    const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 874, height: 402 }, children: [node({ role: 'button', identifier: 'pay', rect: { x: 50, y: 500, width: 100, height: 40 } })] });
    const fake = ios(tree, PORTRAIT);
    await expect(scrollUntilVisible(fake, 'id:pay', { eyes: NO_EYES, maxSwipes: 0 })).rejects.toThrow('element in tree but never intersected the 874x402 viewport');
    await expect(tapElement(fake, 'id:pay', OPTS)).rejects.toThrow('id:pay is off screen at (100,520) on a 874x402 screen');
  });

  it('the turn after a fling is judged in EVERY box that counts — a target beyond the far edge one way up but clipped at both edges the other is not turned for', async () => {
    const rows = [0, 400, 800, 1200, 1600, 2000, 2400, 2950].map((y) => node({ role: 'text', rect: { x: 0, y, width: 852, height: 50 } }));
    const fake = ios(idbRoot(...rows, node({ role: 'button', identifier: 'go', rect: { x: 300, y: 900, width: 450, height: 40 } })), { width: 393, height: 852 });
    expect((await usableScreen(fake, { tree: await fake.uiTree() }))?.boxes).toHaveLength(2);
    const swipe = fake.swipe.bind(fake);
    fake.swipe = async (from, to) => {
      await swipe(from, to);
      fake.live().children[8].rect = { x: -30, y: 100, width: 450, height: 40 }; // left edge cut: beyond it on 852x393, across both edges on 393x852
    };
    await scrollUntilVisible(fake, 'id:go', { eyes: NO_EYES, direction: 'right', fully: true, maxSwipes: 2, settleMs: 0 }).catch(() => undefined);
    expect(fake.swipes).toHaveLength(2);
    for (const s of fake.swipes) expect(s.to.x).toBeLessThan(s.from.x); // content to the right both times: finger left, never turned
  });
});

/**
 * iOS's status band counts as OFF the screen for a tap (2026-10-09, the owner's decision on device check C3-1.3 of
 * docs/bugs/2026-10-08-tap-and-scroll-until-ignore-pinned-app-chrome.md): a plain `scroll_until` stopped with
 * `priority_select` at `24,-20` and the tap went to (201,6) — the status bar, which scrolled the form to its top.
 * The band is the top safe-area inset (adapters/ios-screen-bands.ts#iosStatusBand): 62 pt on the measured 402x874.
 */
describe('iOS\'s status band (2026-10-09)', () => {
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 };
  /** The SWIFT form as idb lists it (tests/fixtures/idb-swift-form-continue.json), `priority_select` at `y`, on `platform`. */
  const swiftForm = async (y: number, platform: 'ios' | 'android' = 'ios') => {
    const tree = parseIdbDescribeAll(await readFile(new URL('../fixtures/idb-swift-form-continue.json', import.meta.url), 'utf8'));
    tree.children.find((n) => n.identifier === 'swift_payment.form.priority_select')!.rect.y = y;
    const fake = new FakeAdapter({ form: tree }, 'form');
    fake.platform = platform;
    fake.keyboard = undefined;
    // The iOS adapter adds its status band (adapters/ios-screen-bands.ts); Android reads its own
    // (adapters/android.ts#systemBands), which this fake leaves out.
    fake.viewportSize = platform === 'ios' ? { width: 402, height: 874, statusBand: 62 } : { width: 402, height: 874 };
    return fake;
  };
  const PRIORITY = 'id:swift_payment.form.priority_select';

  it('the measured stop (24,-20, centre (201,6)): refused as under the status bar, nothing tapped', async () => {
    const fake = await swiftForm(-20);
    const error = await tapElement(fake, PRIORITY, OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OffScreenRefusal);
    expect((error as Error).message).toBe(
      `${PRIORITY} is under the status bar at (201,6), in the top 62 of the screen (tree units), where a tap goes to the status bar ` +
        '(rect 24,-20 354x52) — if it lies in a scroll view, scroll_until it first, to move it out from under the bar; ' +
        'if not, no scroll moves it out: it is pinned under the status bar (a layout that does not keep clear of it?) — fix the layout, or tap something else; nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
  });

  /**
   * The remedy as far as the tree knows it (a button pinned at the top is never told to `scroll_until it first`, which
   * no scroll does). A WDA-shaped tree has ancestry: a button in no scroll view is pinned there; one in a `scrollable`
   * or a `webview` is scrolled out. idb's flat list has none, so it says both (above).
   */
  describe('the remedy says what can move it', () => {
    const pinnedAt = (inScrollView: boolean | 'webview') => {
      resetLayout();
      const close = node({ role: 'button', label: 'Close', identifier: 'close', rect: { x: 340, y: 14, width: 44, height: 40 } });
      const content = inScrollView ? node({ role: inScrollView === 'webview' ? 'webview' : 'scrollable', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [close] }) : close;
      const fake = new FakeAdapter({ s: node({ role: 'other', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [content] }) }, 's');
      fake.platform = 'ios';
      fake.keyboard = undefined;
      fake.viewportSize = { width: 402, height: 874, statusBand: 62 };
      return fake;
    };

    it('in no scroll view (a layout that ignores the safe area): pinned, no scroll_until offered — still refused, nothing tapped', async () => {
      const fake = pinnedAt(false);
      const error = await tapElement(fake, 'id:close', OPTS).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OffScreenRefusal);
      expect((error as Error).message).toBe(
        "id:close is under the status bar at (362,34), in the top 62 of the screen (tree units), where a tap goes to the status bar (rect 340,14 44x40) — " +
          'it lies in no scroll view, so no scroll moves it out: it is pinned under the status bar (a layout that does not keep clear of it?) — fix the layout, or tap something else; nothing was tapped',
      );
      expect((error as Error).message).not.toContain('scroll_until');
      expect(fake.tapPoints).toEqual([]);
    });

    it('in a scroll view: scroll_until it out', async () => {
      const error = await tapElement(pinnedAt(true), 'id:close', OPTS).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OffScreenRefusal);
      expect((error as Error).message).toContain('(rect 340,14 44x40) — it lies in a scroll view — scroll_until it first, to move it out from under the bar; nothing was tapped');
    });

    it('in a web view (a WKWebView\'s page scrolls): scroll_until it out, never "pinned"', async () => {
      const error = await tapElement(pinnedAt('webview'), 'id:close', OPTS).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OffScreenRefusal);
      expect((error as Error).message).toContain('— it lies in a scroll view — scroll_until it first');
      expect((error as Error).message).not.toContain('pinned');
    });
  });

  it('the band by the screen\'s size, held upright: measured on the 402x874, the iPhone Air and two iPads, published insets elsewhere, 20 on a size not in the table', () => {
    expect([iosStatusBand({ width: 402, height: 874 }), iosStatusBand({ width: 874, height: 402 }), iosStatusBand({ width: 393, height: 852 }), iosStatusBand({ width: 375, height: 667 })]).toEqual([62, 62, 59, 20]);
    // Read by the lab app (docs/truth/live-records/ios-measure/a219-*): the iPhone Air, the iPad mini, the 11-inch iPad Pro.
    expect([iosStatusBand({ width: 420, height: 912 }), iosStatusBand({ width: 1133, height: 744 }), iosStatusBand({ width: 834, height: 1210 })]).toEqual([68, 32, 32]);
    // An iPad not measured, and a size newer than the table.
    expect([iosStatusBand({ width: 1024, height: 1366 }), iosStatusBand({ width: 500, height: 1000 })]).toEqual([IOS_MIN_STATUS_BAND, IOS_MIN_STATUS_BAND]);
  });

  it("the band held sideways: an iPad's own, none on an iPhone", () => {
    expect([iosSidewaysStatusBand({ width: 744, height: 1133 }), iosSidewaysStatusBand({ width: 1210, height: 834 }), iosSidewaysStatusBand({ width: 1024, height: 1366 })]).toEqual([32, 32, IOS_MIN_STATUS_BAND]);
    expect([iosSidewaysStatusBand({ width: 402, height: 874 }), iosSidewaysStatusBand({ width: 440, height: 956 })]).toEqual([undefined, undefined]);
  });

  /** Each recorded raw tap of the measurement against the tap's own on-screen rule, on the recorded screen. */
  it.each(['a243-ipad-mini', 'a243-ipad-pro-11', 'a243-iphone-17'])('%s: a point is refused as under the bar exactly where the bar took the tap', async (leg) => {
    const answer = JSON.parse(await readFile(new URL(`../../docs/truth/live-records/ios-measure/${leg}/answer.json`, import.meta.url), 'utf8')) as {
      readings: { screen: { width: number; height: number }; taps: { at: [number, number]; took: string }[] }[];
    };
    for (const { screen: { width, height }, taps } of answer.readings) {
      const band = iosSidewaysStatusBand({ width, height });
      const device = { width: Math.min(width, height), height: Math.max(width, height), statusBand: iosStatusBand({ width, height }), ...(band !== undefined && { sidewaysStatusBand: band }) };
      for (const { at: [x, y], took } of taps) {
        const button = node({ role: 'button', identifier: 'b', rect: { x: x - 2, y: y - 2, width: 4, height: 4 } });
        const fake = new FakeAdapter({ s: node({ role: 'other', rect: { x: 0, y: 0, width, height }, children: [button] }) }, 's');
        fake.viewportSize = device;
        const outcome = await tapElement(fake, 'id:b', OPTS).then(() => "the app's control", (e: unknown) => (e instanceof OffScreenRefusal ? 'the status bar' : String(e)));
        expect(`${width}x${height} ${x},${y}: ${outcome}`).toBe(`${width}x${height} ${x},${y}: ${took}`);
      }
    }
  });

});

/**
 * Android's navigation band (Spec B, D7; triage of the round-8 device check): mp-native draws Account Detail edge to edge,
 * its `row_4` 66,2152 948x68 lies under the navigation bar (2154–2220 on the Pixel_3a), and the tap went to (540,2186) —
 * Back, Home or Recents on three-button navigation. Refused whatever the navigation mode, in the bar's own words.
 */
describe('Android\'s navigation band', () => {
  const OPTS = { eyes: NO_EYES, ...REFUSE, timeoutMs: 60, pollMs: 2 };
  const PIXEL = { width: 1080, height: 2220, statusBand: 66, navigationBand: 2154 };
  const accountDetailTop = async () => {
    const fake = new FakeAdapter({ s: { ...(JSON.parse(await readFile(new URL('../fixtures/android-ui-snapshot-compose.json', import.meta.url), 'utf8')).screens.accountDetailTop as UiNode), paddedTouchTargets: true } }, 's');
    fake.viewportSize = PIXEL;
    return fake;
  };

  it('row_4 at the top of Account Detail: refused as under the navigation bar, scroll_until offered (it lies in the list), nothing tapped', async () => {
    const fake = await accountDetailTop();
    const error = await tapElement(fake, 'id:transactions.list.row_4', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OffScreenRefusal);
    expect((error as Error).message).toBe(
      'id:transactions.list.row_4 is under the navigation bar at (540,2186), from y 2154 to the bottom of the screen (tree units), where a tap goes to the navigation bar ' +
        '(rect 66,2152 948x68) — it lies in a scroll view — scroll_until it first, to move it out from under the bar; nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
  });

  it('a node in no scroll view under the bar is pinned there: no scroll_until offered', async () => {
    resetLayout();
    const bar = node({ role: 'button', label: 'Pay', identifier: 'pay', rect: { x: 0, y: 2160, width: 1080, height: 60 } });
    const fake = new FakeAdapter({ s: node({ role: 'other', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [bar] }) }, 's');
    fake.viewportSize = PIXEL;
    const error = await tapElement(fake, 'id:pay', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OffScreenRefusal);
    expect((error as Error).message).toBe(
      'id:pay is under the navigation bar at (540,2190), from y 2154 to the bottom of the screen (tree units), where a tap goes to the navigation bar (rect 0,2160 1080x60) — ' +
        'it lies in no scroll view, so no scroll moves it out: it is pinned under the navigation bar (a layout that does not keep clear of it?) — fix the layout, or tap something else; nothing was tapped',
    );
    expect(fake.tapPoints).toEqual([]);
  });

  it('scroll_until then tap: the plain stop goes on until the centre clears the band, and the tap that follows lands', async () => {
    resetLayout();
    let offset = 0;
    const fake = new (class extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        const row = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 2160 - offset, width: 1080, height: 60 } });
        return node({ role: 'other', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [{ ...node({ role: 'container', rect: { x: 0, y: 300, width: 1080, height: 1920 }, children: [row] }), clipsDescendants: true }] });
      }
      override async swipe(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
        offset = Math.min(offset + Math.round(from.y - to.y), 400);
      }
      override async tap(x: number, y: number): Promise<void> {
        this.tapPoints.push({ x, y });
      }
    })({ s: node({ role: 'other' }) }, 's');
    fake.viewportSize = PIXEL;
    const result = await scrollUntilVisible(fake, 'id:row', { ...FAST, timeoutMs: 5_000 });
    expect(result.swipes).toBeGreaterThan(0);
    await tapElement(fake, 'id:row', OPTS);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 2190 - offset }]);
    expect(2190 - offset).toBeLessThan(2154);
  });
});

describe('resolveSettled — a handed-on first sample (ADR 0030)', () => {
  const at = (y: number, extra: UiNode[] = []) =>
    screen(node({ role: 'button', identifier: 'go', rect: { x: 0, y, width: 100, height: 40 } }), ...extra);
  /** An adapter whose reads return `trees` in turn (the last one repeated), counting them. */
  const reading = (...trees: UiNode[]) => {
    let reads = 0;
    return {
      adapter: { uiTree: async () => structuredClone(trees[Math.min(reads++, trees.length - 1)]) },
      reads: () => reads,
    };
  };
  const handing = (tree: UiNode) => {
    let given = false;
    return { take: () => (given ? undefined : ((given = true), { tree, startedAt: performance.now(), endedAt: performance.now() })) };
  };

  // Exactly one device read, and the tree returned is the fresh one.
  it('a handed read and one fresh read at the same rect settle', async () => {
    const fresh = at(100, [node({ identifier: 'fresh-marker' })]);
    const { adapter, reads } = reading(fresh);
    const settled = await resolveSettled(adapter, { id: 'go' }, {
      ambiguous: 'first',
      pollMs: 5,
      first: handing(at(100)),
    });
    expect(reads()).toBe(1);
    expect(settled.tree.children.some((c) => c.identifier === 'fresh-marker')).toBe(true);
  });

  // An element that moved between the handed read and the fresh one needs a second fresh read.
  it('never settles on the hand-off alone', async () => {
    const { adapter, reads } = reading(at(140), at(140));
    const settled = await resolveSettled(adapter, { id: 'go' }, {
      ambiguous: 'first',
      pollMs: 5,
      first: handing(at(100)),
    });
    expect(settled.node.rect.y).toBe(140);
    expect(reads()).toBe(2);
  });

  // The target gone from every fresh read is not found — not "never held still".
  it('a handed sighting is not a sighting', async () => {
    const { adapter } = reading(rendered());
    const opts = { ambiguous: 'first', pollMs: 5, timeoutMs: 20, first: handing(at(100)) } as const;
    const settling = resolveSettled(adapter, { id: 'go' }, opts);
    await expect(settling).rejects.toBeInstanceOf(ElementNotFoundError);
  });

  it('an ambiguous handed tree refuses nothing: the fresh reads decide', async () => {
    const twice = screen(
      node({ role: 'text', identifier: 'go', rect: { x: 0, y: 0, width: 10, height: 10 } }),
      node({ role: 'text', identifier: 'go', rect: { x: 0, y: 50, width: 10, height: 10 } }),
    );
    const { adapter, reads } = reading(at(100), at(100));
    const settled = await resolveSettled(adapter, { id: 'go' }, {
      ambiguous: 'refuse',
      pollMs: 5,
      first: handing(twice),
    });
    expect(settled.node.rect.y).toBe(100);
    expect(reads()).toBe(2);
  });
});

// D35 → L5 (ADR 0040): the settle's cadence is the adapter's fact (types.ts#DeviceAdapter.settleCadenceMs) unless the
// caller pins one. On virtual time, so a fake read costs exactly what its uiTree moves the clock by.
describe('settleCadence — the settle cadence is the tree source\'s (ADR 0040)', () => {
  it.each([
    ['no fact, no pollMs: the default', {}, {}, DEFAULT_POLL_MS],
    ['the fact alone', { settleCadenceMs: 300 }, {}, 300],
    ["the caller's pollMs wins over the fact", { settleCadenceMs: 300 }, { pollMs: 2 }, 2],
    ["the caller's pollMs with no fact", {}, { pollMs: 7 }, 7],
    ['a pollMs of 0 is a value', { settleCadenceMs: 300 }, { pollMs: 0 }, 0],
    ['a fact of 0 is a value', { settleCadenceMs: 0 }, {}, 0],
  ])('%s', (_what, adapter: { settleCadenceMs?: number }, opts: { pollMs?: number }, cadence) => {
    expect(settleCadence(adapter, opts)).toBe(cadence);
  });

  it('the default is 500', () => {
    expect(DEFAULT_POLL_MS).toBe(500);
  });
});

describe('resolveSettled — at the adapter\'s settle cadence (ADR 0040)', () => {
  beforeEach(() => {
    useVirtualTime();
    resetSleeps();
    resetLayout();
  });

  /** A fake holding one static button, whose read costs `readMs` (the clock moved inside uiTree), with `fact` as its cadence. */
  const holding = (fact: number | undefined, readMs = 0) => {
    const fake = new FakeAdapter({ s: screen(el({ role: 'button', identifier: 'target' })) }, 's');
    if (fact !== undefined) fake.settleCadenceMs = fact;
    const origTree = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      vi.advanceTimersByTime(readMs);
      return origTree();
    };
    return fake;
  };

  it('a fact of 300 and no pollMs: a target static from the first read settles after one 300 ms pause', async () => {
    await resolveSettled(holding(300), { id: 'target' }, FIRST);
    expect(sleeps).toEqual([300]);
  });

  it('the pause counts the read (ADR 0029): a 40 ms read leaves 260, a 200 ms one the 150 floor', async () => {
    await resolveSettled(holding(300, 40), { id: 'target' }, FIRST);
    expect(sleeps).toEqual([260]);
    resetSleeps();
    await resolveSettled(holding(300, 200), { id: 'target' }, FIRST);
    expect(sleeps).toEqual([150]);
  });

  it("a caller's pollMs wins over the fact", async () => {
    await resolveSettled(holding(300), { id: 'target' }, { ...FIRST, pollMs: 2 });
    expect(sleeps).toEqual([2]);
  });

  it('no fact and no pollMs: the unchanged default, 500', async () => {
    await resolveSettled(holding(undefined), { id: 'target' }, FIRST);
    expect(sleeps).toEqual([500]);
  });

  it('a handed first sample under the fact: the fresh read starts 300 − the handed read − the time since it ended', async () => {
    const fake = holding(300);
    const handed = await fake.uiTree();
    const now = performance.now();
    let given = false;
    const first = { take: () => (given ? undefined : ((given = true), { tree: handed, startedAt: now - 50, endedAt: now - 20 })) };
    await resolveSettled(fake, { id: 'target' }, { ...FIRST, first });
    expect(sleeps).toEqual([300 - 30 - 20]);
  });

  it('resolvePresent makes no stability claim: it polls at 500 whatever the fact', async () => {
    const fake = holding(300);
    const present = screen(el({ role: 'button', identifier: 'target' }));
    let reads = 0;
    fake.uiTree = async () => (reads++ === 0 ? screen() : structuredClone(present));
    await resolvePresent(fake, { id: 'target' }, FIRST);
    expect(sleeps).toEqual([500]);
  });
});

/**
 * A wait whose last read was BARE decided nothing (ui-tree/miss.ts#missOf, A150): the tap says the bare note beneath
 * "… to appear" — not the active-window hint, not idb's dialect, not "close it first" on a layer still loading — and
 * is no absence (miss.ts#missSawScreen): a MissedError carrying the bare miss, never ElementNotFoundError. An empty
 * presented layer keeps its own headline, a plain Error.
 */
describe('resolvePresent on a bare last read: the bare note, and no absence', () => {
  const LAB = new URL('../fixtures/truth/', import.meta.url);
  const heldNo = async (): Promise<UiNode> => {
    const raw = await readFile(new URL('android-averi_lab-api33/held-no.xml', LAB), 'utf8');
    return parseDump(raw.slice(0, raw.lastIndexOf('>') + 1));
  };
  const heldNoIdb = async (): Promise<UiNode> => parseIdbDescribeAll(await readFile(new URL('ios-iphone17-ios27/held-no.idb.json', LAB), 'utf8'));
  const loading = (shape: string): string =>
    `the last UI tree read was bare, ${shape} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), ` +
    'so it could not decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs';
  /** What `wait` rejected with — a wait that resolved fails the test. */
  const rejection = (wait: Promise<unknown>): Promise<Error> =>
    wait.then(
      () => {
        throw new Error('the wait resolved');
      },
      (e: unknown) => e as Error,
    );
  const missOn = (tree: UiNode, target: { id: string }) => rejection(resolvePresent(new FakeAdapter({ s: tree }, 's'), target, { ...FIRST, timeoutMs: 50, pollMs: 5 }));

  beforeEach(() => {
    useVirtualTime();
  });

  it('uiautomator\'s bare decor (held-no): the bare note, not the active-window hint', async () => {
    const error = await missOn(await heldNo(), { id: 'ghost' });
    expect(error.message).toBe(`Timed out after 50ms waiting for element id:"ghost" to appear\n  (${loading('6 nodes (roles: container ×5, other ×1)')})`);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect(missCarried(error)?.of).toBe('bare');
  });

  it('idb\'s bare launch read (held-no), an id alone: the bare note, not idb\'s dialect', async () => {
    const error = await missOn(await heldNoIdb(), { id: 'ghost' });
    expect(error.message).toBe(`Timed out after 50ms waiting for element id:"ghost" to appear\n  (${loading('2 nodes (roles: container ×1, other ×1)')})`);
    expect(missCarried(error)?.of).toBe('bare');
  });

  it('a presented layer holding a spinner is still loading: the bare loading note, not "close it first"', async () => {
    const sheet = await missOn(spinnerSheet(), { id: 'login' });
    expect(sheet.message).toBe(`Timed out after 50ms waiting for element id:"login" to appear\n  (${loading('5 nodes (roles: other ×3, container ×1, progress ×1)')})`);
    expect(sheet).not.toBeInstanceOf(ElementNotFoundError);
    expect(missCarried(sheet)?.of).toBe('bare');
    const dialog = await missOn(spinnerDialog(), { id: 'login' });
    expect(dialog.message).toBe(`Timed out after 50ms waiting for element id:"login" to appear\n  (${loading('3 nodes (roles: container ×2, progress ×1)')})`);
    expect(missCarried(dialog)?.of).toBe('bare');
  });

  it('an empty presented layer: its own headline, a plain Error carrying nothing', async () => {
    const error = await missOn(emptyDialog(), { id: 'login' });
    expect(error.message).toBe(
      'Timed out after 50ms: element id:"login" is not in the tree, which lists only the window presented on top (the tree source lists the active window alone) — a dialog is presented over it — close it first',
    );
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    expect(missCarried(error)).toBeUndefined();
  });

  it('a failed last read carries no miss: the raw read error never rides out on a MissedError', async () => {
    const fake = new FakeAdapter({}, 'unused');
    fake.uiTree = async () => {
      throw new Error('idb returned an empty accessibility tree (Application)\nThe app may still be rendered');
    };
    const error = await rejection(resolvePresent(fake, { id: 'login' }, { ...FIRST, timeoutMs: 50, pollMs: 5 }));
    expect(missCarried(error)).toBeUndefined();
    expect(error.message).toContain('The app may still be rendered');
  });
});

describe('absenceError — absence only where the miss saw the screen', () => {
  const seen = { sighted: false, treesRead: 2 };
  it('a rendered miss is ElementNotFoundError; a bare or presented one is a plain Error', () => {
    expect(absenceError('m', { ...seen, miss: { of: 'activeWindow' } })).toBeInstanceOf(ElementNotFoundError);
    expect(absenceError('m', { ...seen, miss: { of: 'none' } })).toBeInstanceOf(ElementNotFoundError);
    expect(absenceError('m', seen)).toBeInstanceOf(ElementNotFoundError);
    const bare = absenceError('m', { ...seen, miss: { of: 'bare', reading: { shape: 's', cure: 'awaitRender', contents: 'c' } } });
    expect(bare).not.toBeInstanceOf(ElementNotFoundError);
    expect(missCarried(bare)).toBeUndefined();
    expect(absenceError('m', { ...seen, miss: { of: 'presented', layer: { kind: 'dialog' }, listed: 'window' } })).not.toBeInstanceOf(ElementNotFoundError);
  });
});
