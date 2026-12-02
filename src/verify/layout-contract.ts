import { z } from 'zod';
import { errorMessage } from '../util/error-message.js';

/**
 * The layout contract: a screen's anchors in Figma-frame units, checked into
 * the app repo and passed to `verify` via `contract:`. ONE contract feeds every
 * parity dimension — rect-parity.ts reads the geometry fields, color-parity.ts
 * reads the fill fields, text-parity.ts reads the copy fields — so it is owned
 * here rather than by any one consumer.
 *
 * `bg` / `bg_dark` / `sample` / `text` / `text_dynamic` are declared but
 * deliberately typed `unknown`:
 * the contract is hand-written JSON, and the actionable diagnosis for a bad
 * value ("'#white-ish' is neither #RRGGBB(AA) nor a <hue>.<colorN> token
 * name", "unknown sample mode") belongs to the comparator that knows what the
 * field means. Typing them here would replace those messages with a generic
 * zod parse error at load time, and would reject a contract whose colour
 * fields are wrong even for a caller only asking for geometry.
 *
 * The deferred diagnosis does not wait for the device. It belongs to the
 * comparators — and it ALSO runs before the legs, through the validator each
 * one exports (`validateRectContract`, `validateColorContract`,
 * `validateTextContract`): the comparator's own field parsing run over the
 * contract alone, collected by `problemsThrownBy` below. run/verify.ts asks
 * only the dimensions whose table this contract would produce, so the
 * geometry-only caller above is never rejected for a colour field, and
 * refuses the run when any of them answers. Without it a `bg: "#white"`
 * would cost a full two-platform device run to discover.
 *
 * Both schemas stay `.passthrough()`: unknown fields (`_note`, future
 * dimensions) must survive a round trip, never be rejected.
 */

const anchorSchema = z
  .object({
    id: z.string().min(1),
    // Geometry, Figma-frame units (rect-parity.ts).
    x: z.number().optional(),
    y: z.number().optional(),
    w: z.number().optional(),
    h: z.number().optional(),
    // Fill (color-parity.ts) — validated by the comparator, see header.
    /** Expected fill under the light theme: '#RRGGBB(AA)' or a `<hue>.<colorN>` token name. */
    bg: z.unknown().optional(),
    /** Expected fill under the dark theme; without it, dark runs skip vs-contract. */
    bg_dark: z.unknown().optional(),
    /** Sampling strategy: 'dominant' (default) or 'patches'. */
    sample: z.unknown().optional(),
    // Copy (text-parity.ts) — validated by the comparator, see header.
    /**
     * The exact string this anchor RENDERS, asserted on both platforms.
     * Declaring it (or `text_dynamic`) is what opts an anchor into the text
     * check at all. Placeholder copy must be asserted in the EMPTY state:
     * measured 2026-08-14, iOS drops the placeholder node once the field is
     * filled, so the same assert after a fill step finds nothing to compare.
     */
    text: z.unknown().optional(),
    /**
     * True for amounts, balances and dates: values whose formatting
     * legitimately differs per locale (`1,121.00` vs `1 121,00`) and whose node
     * granularity differs too (Android splits the balance across two nodes
     * where iOS renders one). Literal comparison — and with it the size check,
     * which needs identical strings — is skipped for these.
     */
    text_dynamic: z.unknown().optional(),
    /**
     * Opt this anchor OUT of the derived shape (`aspect`) comparison.
     *
     * Omitting `w`/`h` deliberately does NOT do this, and must not: the aspect
     * row exists precisely to catch a shape bug on an anchor whose height the
     * contract never pinned (the 1.81-vs-1.60 card, ported as a regression
     * test). Omission says "I did not pin this side"; it cannot say "the two
     * platforms derive this side by different mechanisms and I have diagnosed
     * that" — and only the second is a reason to stop comparing.
     *
     * The row still prints both measured ratios, marked `opt-out`; only the
     * comparison stops. A drift in the printed numbers stays visible.
     *
     * Set it where that diagnosis exists, with the reason next to it. Measured
     * 2026-08-27: Android's a11y touch-target floor inflates a section header's
     * node box to 48 while iOS pads out and back in, leaving 44 — a 10.73%
     * aspect spread against correct code, one point below the 11.71% of the
     * real bug above, so no tolerance can separate them.
     */
    aspect: z.boolean().optional(),
  })
  .passthrough();

/**
 * One anchor per id: every table keys its rows by the anchor's id (color-parity.ts reads a row's verdict off the
 * findings that name its id), so a second anchor of one id took the first one's findings as its own. Each repeat is
 * refused, naming the anchor it repeats; ids compare exactly, as the tree's do (ui-tree/selectors.ts#findBySpec).
 */
function uniqueIds(anchors: { id: string }[], ctx: z.RefinementCtx): void {
  const first = new Map<string, number>();
  anchors.forEach(({ id }, i) => {
    const at = first.get(id);
    if (at === undefined) first.set(id, i);
    else ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, 'id'], message: `duplicate anchor id ${JSON.stringify(id)} (anchors.${at} has it)` });
  });
}

const contractSchema = z
  .object({
    screen: z.string().optional(),
    tolerance_pct: z.number().positive().optional(),
    /** Max CIEDE2000 on the android-vs-ios axis; vs-contract runs at 1.5x. */
    tolerance_de: z.unknown().optional(),
    /**
     * Max relative ink-height difference in %, android-vs-ios (default 10).
     * Measured basis: a matching pair reads 0.74% apart, the known 22sp-vs-17pt
     * title drift reads 12.63% apart.
     */
    tolerance_size_pct: z.unknown().optional(),
    /**
     * Max spread in % for the derived `aspect` row, android-vs-ios. Separate
     * from `tolerance_pct` because they are DIFFERENT QUANTITIES:
     * `tolerance_pct` is a delta in % of screen width, while an aspect spread
     * is a relative % of a ratio. Nothing converts one into the other, and the
     * confusion is worst on high-ratio elements, where the short side
     * dominates and a 1 px measurement difference reads as several percent.
     *
     * Defaults to `tolerance_pct` — a looser default would have to clear
     * 10.73% to silence the measured false positives, which is above the
     * 11.71% of a real bug this check caught.
     * Loosen it per contract, with the measurement that justifies it.
     */
    tolerance_aspect_pct: z.unknown().optional(),
    figma_frame_width: z.number().positive().optional(),
    anchors: z.array(anchorSchema).min(1).superRefine(uniqueIds),
  })
  .passthrough();

export type LayoutContract = z.infer<typeof contractSchema>;
export type LayoutAnchor = z.infer<typeof anchorSchema>;

/**
 * Validate one of the `tolerance_*` fields the schema deliberately leaves
 * `unknown` (see header). The caller passes what to CALL it — 'color parity:
 * tolerance_de', 'text parity: tolerance_size_pct' — so the message still
 * names the comparator and the field the author actually typed, which is the
 * whole reason these are not typed at load time; only the rule itself (a
 * finite number above zero, never NaN, never a string that looks numeric) is
 * shared. A tolerance that silently defaulted instead of throwing would make
 * every row in the table pass for the wrong reason.
 */
export function positiveTolerance(raw: unknown, what: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new Error(`${what} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

/**
 * The pure half of a comparator's field parsing, run without a capture: call
 * each check, keep the message of every one that throws.
 *
 * It takes the comparator's OWN parsing functions as thunks rather than a
 * second, declarative copy of their rules — so a validator built on it cannot
 * disagree with the comparator about what is invalid or how to say it (the
 * messages are the contract with the person editing the JSON; deletion test:
 * remove this and each of the three validators grows its own try/catch loop).
 * Where the comparator stops at its FIRST throw, this visits every check, so
 * one refusal lists everything there is to fix in one edit.
 *
 * `prefix` is how a contract problem is told from a BUG:
 * every diagnosis a comparator words opens with its own name ('color parity:
 * '), so only a throw whose message opens with it is collected; anything else
 * — a TypeError inside a thunk — is rethrown. Catching everything would have
 * reported a defect in averi as "your contract is invalid", sending the
 * author to fix a file that is fine. The thunks return nothing on purpose:
 * this reads what a check THROWS, never what it parsed.
 */
export function problemsThrownBy(prefix: string, checks: (() => void)[]): string[] {
  const problems: string[] = [];
  for (const check of checks) {
    try {
      check();
    } catch (e) {
      const message = errorMessage(e);
      if (!message.startsWith(prefix)) throw e;
      problems.push(message);
    }
  }
  return problems;
}

export function parseLayoutContract(jsonText: string, source = 'layout contract'): LayoutContract {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (e) {
    throw new Error(`${source}: not valid JSON — ${errorMessage(e)}`);
  }
  return checkLayoutContract(raw, source);
}

/**
 * parseLayoutContract past its JSON: a contract already in memory held to the one schema, so what its type cannot
 * say — one anchor per id, at least one anchor, a positive `tolerance_pct` — is refused here, worded alike.
 */
export function checkLayoutContract(raw: unknown, source = 'layout contract'): LayoutContract {
  const result = contractSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`${source}: ${issues}`);
  }
  return result.data;
}
