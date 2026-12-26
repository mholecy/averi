import type { Platform } from '../corpus.js';
import type { Call, Outcome } from '../differential.js';
import { claimsTap, isError, namesKeyboard, snapshotNodes, type SnapshotNode } from '../../truth/replies.js';
import type { CellTruth, ControlTruth, FieldTruth, Rect } from '../../truth/schema.js';
import { nearPoint, otherControlsFired, probePoint } from '../../truth/truth.js';
import { ocrFailsClosed } from './text.js';
import { BUDGET_MS, classed, closesItsOwnLayer, failed, first, IDB_REASONS, judgedUnlisted, notTapped, passed, passes, pointsText, presentedRemedyMissing, reachedWithNoSwipe, REASONS_AND_KEYBOARD, REASONS_AND_KEYBOARD_UNLISTED, said, swipes, tappedInside, tapPoints, touchDowns, within, type Expectation } from './judges.js';

/** docs/verification.md, Field errors. */
export type PairingRule =
  | 'same identifier below the field'
  | 'own error identifier close under the field'
  | 'named neither way: not seen'
  | 'another field between: pairs with none'
  | 'too far under the field: pairs with none';

const ERROR_ID = /[._-]error$/i;
/** verification.md: "at most 24 pt above it, or the field's height when that is more". */
const MAX_GAP = 24;
const bottom = (r: Rect) => r.y + r.height;
const overlapX = (a: Rect, b: Rect) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);

/** Applied to the app's frames, not the tree's. */
export function pairingOf(fields: readonly FieldTruth[], field: FieldTruth, id: string, frame: Rect): PairingRule {
  if (id === field.id && frame.y >= bottom(field.frame)) return 'same identifier below the field';
  if (!ERROR_ID.test(id)) return 'named neither way: not seen';
  const column = fields.filter((f) => overlapX(f.frame, frame) > 0 && bottom(f.frame) <= frame.y);
  const nearest = column.reduce<FieldTruth | undefined>((a, f) => (a === undefined || bottom(f.frame) > bottom(a.frame) ? f : a), undefined);
  if (nearest !== field) return 'another field between: pairs with none';
  return frame.y - bottom(field.frame) <= Math.max(MAX_GAP, field.frame.height) ? 'own error identifier close under the field' : 'too far under the field: pairs with none';
}

/**
 * Where one component id is shared by every field and its title, the next field's title could read as this field's
 * error.
 */
export function sharedTitleBelow(fields: readonly FieldTruth[], field: FieldTruth): FieldTruth | undefined {
  const below = fields.filter((g) => g !== field && g.titleId === field.id && g.titleFrame !== undefined && g.titleFrame.y >= bottom(field.frame) && overlapX(g.titleFrame, field.frame) > 0);
  return below.reduce<FieldTruth | undefined>((a, g) => (a === undefined || g.titleFrame!.y < a.titleFrame!.y ? g : a), undefined);
}

const PAIRS: ReadonlySet<PairingRule> = new Set(['same identifier below the field', 'own error identifier close under the field']);

export type FormExpectation = Expectation & { target: string };

export const tappedAfterBack =
  (frame: Rect) =>
  (o: Outcome): string | undefined => {
    if (!claimsTap(o.reply)) return `not tapped: ${first(o)}`;
    const back = o.device.findIndex((d) => d.startsWith('adb shell input keyevent 4'));
    const tapAt = o.device.findIndex((d) => /^adb shell input tap /.test(d));
    if (back < 0 || back > tapAt) return said(o, 'Tapped without a back before the tap');
    const points = tapPoints(o);
    if (points.length !== 1 || !within(points[0], frame)) return said(o, `Tapped at ${pointsText(points)}, not once inside its frame`);
    return undefined;
  };

export const notTappedOrInPiece =
  (piece: Rect) =>
  (o: Outcome): string | undefined => {
    if (!claimsTap(o.reply)) return notTapped(o);
    return tappedInside(o, piece, 'its piece');
  };

export const tapAfterBackOnPiece =
  (centre: { x: number; y: number }, fires: string | undefined, piece: Rect | undefined) =>
  (o: Outcome): string | undefined => {
    const atCentre = tapPoints(o).filter((p) => nearPoint(p, centre));
    if (fires !== undefined && atCentre.length > 0) return said(o, `tapped at its centre ${pointsText(atCentre)}, which after back ${fires}`);
    if (!claimsTap(o.reply)) return notTapped(o);
    if (piece === undefined) return said(o, 'Tapped, where no tap after back reached it');
    return tappedInside(o, piece, 'its piece after back');
  };

/** averi sets no `error` on Android by contract, but the truth is the message shown: either answer is right there. */
export function snapshotErrorOf(platform: Platform, fields: readonly FieldTruth[], field: FieldTruth): { error: string | undefined; or?: string; why?: string } {
  if (field.error === null) return { error: undefined };
  if (platform === 'android') return { error: undefined, or: field.error.text, why: 'Android sets none' };
  // No frame of the message captured: the rules cannot be applied to it, so neither answer is ruled out.
  if (field.errorFrame === undefined) return { error: undefined, or: field.error.text, why: `${field.error.id}: no frame of it captured, no pairing judged` };
  return { error: PAIRS.has(pairingOf(fields, field, field.error.id, field.errorFrame)) ? field.error.text : undefined };
}

/** The smallest: some trees list a wrapper with the field's role. */
const textfieldAt = (nodes: readonly SnapshotNode[], centre: { x: number; y: number }): SnapshotNode | undefined =>
  nodes.filter((n) => within(centre, n.rect)).reduce<SnapshotNode | undefined>((a, n) => (a === undefined || n.rect.width * n.rect.height < a.rect.width * a.rect.height ? n : a), undefined);

/** As src/verify/text-parity.ts#normalizeText reads it. */
const spaced = (v: string) => v.replace(/\s+/g, ' ').trim();

/** Matched by place, not by identifier, which a component may share with every field. */
function snapshotRow(platform: Platform, fields: readonly FieldTruth[], f: FieldTruth, listedOrNot: boolean): FormExpectation {
  const { error: expected, or, why } = snapshotErrorOf(platform, fields, f);
  const centre = { x: f.frame.x + f.frame.width / 2, y: f.frame.y + f.frame.height / 2 };
  return {
    target: f.tag,
    verb: 'snapshot',
    says:
      expected !== undefined
        ? `its error is ${JSON.stringify(expected)}`
        : or !== undefined
          ? `no error (${why}), or its own ${JSON.stringify(or)}`
          : `no error${platform === 'android' ? ' (Android sets none)' : f.error === null ? ' (none shown)' : ` (${f.error.id}: the rules pair it with none)`}`,
    call: { tool: 'ui_snapshot', args: { platform, filter: 'role:textfield' } },
    read: (o) => {
      const nodes = snapshotNodes(o.reply);
      if (nodes === undefined) return first(o);
      const node = textfieldAt(nodes, centre);
      if (node === undefined) return `no textfield at its centre (${Math.round(centre.x)},${Math.round(centre.y)})`;
      const r = node.rect;
      return `textfield ${node.identifier ?? '(no id)'} ${r.x},${r.y} ${r.width}x${r.height}: ${node.error === undefined || node.error === null ? 'no error' : `error ${JSON.stringify(node.error)}`}`;
    },
    judge: (o) => {
      const nodes = snapshotNodes(o.reply);
      if (nodes === undefined) return `no snapshot: ${first(o)}`;
      const node = textfieldAt(nodes, centre);
      if (node === undefined) return listedOrNot ? undefined : `no textfield at its centre (${Math.round(centre.x)},${Math.round(centre.y)}) in the snapshot`;
      const got = node.error === undefined || node.error === null ? undefined : node.error;
      if (got === undefined) return expected === undefined ? undefined : `no error, where it shows ${JSON.stringify(expected)}`;
      if (expected === undefined) return or !== undefined && spaced(got) === spaced(or) ? undefined : `reads ${JSON.stringify(got)} as its error, where none is paired`;
      return spaced(got) === spaced(expected) ? undefined : `its error ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`;
    },
  };
}

export function formRows(platform: Platform, truth: CellTruth, unlisted: (id: string) => string | undefined = () => undefined): FormExpectation[] {
  const form = truth.form;
  if (form === undefined) return [];
  const out: FormExpectation[] = [];
  const assertCall = (spec: Record<string, unknown>): Call => ({ tool: 'assert', args: { platform, asserts: [{ ...spec, timeout: BUDGET_MS }] } });
  for (const f of form.fields) {
    if (platform === 'android' && f.error !== null) {
      out.push({ target: f.tag, verb: 'error', says: `passes: the message read as text (${f.error.id})`, call: assertCall({ element: { text: f.error.text } }), judge: passes });
    } else if (f.error !== null && f.errorFrame !== undefined) {
      const rule = pairingOf(form.fields, f, f.error.id, f.errorFrame);
      const pairs = PAIRS.has(rule);
      out.push({
        target: f.tag,
        verb: 'error',
        says: `${pairs ? 'passes' : 'fails'} (${rule}: ${f.error.id})`,
        call: assertCall({ element: { id: f.id }, error: f.error.text }),
        judge: (o) => (pairs === passed(o) ? undefined : `${passed(o) ? 'passed' : 'failed'}: ${first(o)}`),
      });
    }
    const shared = f.error === null ? sharedTitleBelow(form.fields, f) : undefined;
    if (shared !== undefined) {
      out.push({
        target: f.tag,
        verb: 'error',
        says: `fails: no error shown (${shared.tag}'s title below it shares its identifier: a title, no error)`,
        call: assertCall({ element: { id: f.id, role: 'textfield' }, error: shared.title }),
        judge: (o) => (failed(o) ? undefined : `passed: ${first(o)}`),
      });
    }
    const situation = form.controls.find((c) => c.tag === f.tag)?.situation;
    out.push(snapshotRow(platform, form.fields, f, situation !== undefined && situation !== 'open'));
    if (truth.cell === 'form-basic') {
      out.push({
        target: `${f.tag}.title`,
        verb: 'text',
        says: `passes: reads ${JSON.stringify(f.title)}`,
        call: assertCall({ element: { id: f.titleId }, text: f.title }),
        judge: passes,
      });
    }
    if (f.value !== '' && f.kind !== 'country') {
      const secure = f.kind === 'pin';
      out.push({
        target: f.tag,
        verb: 'text',
        says: secure ? 'fails: a secure field never reads back as its value' : `passes: reads the model's ${JSON.stringify(f.value)}`,
        call: assertCall({ element: { id: f.id }, text: f.value }),
        judge: (o) => (secure ? (failed(o) ? undefined : `passed: the secure field's value is in the tree`) : passed(o) ? undefined : `failed: ${first(o)}`),
      });
    }
  }
  if (form.screenError !== null && platform === 'android') {
    const e = form.screenError;
    out.push({ target: 'screenError', verb: 'error', says: `passes: the message read as text (${e.id})`, call: assertCall({ element: { text: e.text } }), judge: passes });
  } else if (form.screenError !== null) {
    const e = form.screenError;
    const above = form.fields.filter((f) => overlapX(f.frame, e.frame) > 0 && bottom(f.frame) <= e.frame.y);
    const nearest = above.reduce<FieldTruth | undefined>((a, f) => (a === undefined || bottom(f.frame) > bottom(a.frame) ? f : a), undefined);
    if (nearest !== undefined) {
      const rule = pairingOf(form.fields, nearest, e.id, e.frame);
      const pairs = PAIRS.has(rule);
      out.push({
        target: 'screenError',
        verb: 'error',
        says: `${pairs ? 'passes' : 'fails'} as ${nearest.tag}'s (${rule}: ${Math.round(e.frame.y - bottom(nearest.frame))} pt under it)`,
        call: assertCall({ element: { id: nearest.id }, error: e.text }),
        judge: (o) => (pairs === passed(o) ? undefined : `${passed(o) ? 'passed' : 'failed'}: ${first(o)}`),
      });
    }
  }
  const sharedId = (c: ControlTruth) => form.fields.filter((f) => f.id === c.id).length > 1;
  for (const c of form.controls) if (!sharedId(c)) out.push(...controlRows(platform, c, truth, unlisted(c.id)));
  return out.map(classed);
}

function controlRows(platform: Platform, c: ControlTruth, truth: CellTruth, unlisted?: string): FormExpectation[] {
  const selector = `id:"${c.id}"`;
  const tap: Call = { tool: 'tap', args: { platform, selector } };
  const scroll: Call = { tool: 'scroll_until', args: { platform, selector, direction: 'down' } };
  const target = c.tag;
  const keyboard = truth.form?.keyboard;
  const sheet = truth.form?.sheet;
  switch (c.situation) {
    case 'open': {
      const { frame } = c;
      const rows: FormExpectation[] = [
        {
          target,
          verb: 'tap',
          says: 'Tapped',
          call: tap,
          judge: (o) => {
            if (!claimsTap(o.reply)) return `not tapped: ${first(o)}`;
            return frame === undefined ? undefined : tappedInside(o, frame, 'its frame');
          },
        },
      ];
      if (c.kind === 'button' && keyboard !== null && keyboard !== undefined) {
        rows.push({
          target,
          verb: 'scroll_until',
          says: 'reached with no swipe (pinned above the keyboard)',
          call: scroll,
          judge: reachedWithNoSwipe,
        });
      }
      return rows;
    }
    case 'under-keyboard': {
      // Rects, not bands: beside a floating panel the screen is the app's.
      const top = keyboard?.frame.y ?? Infinity;
      const panels = keyboard?.panels ?? [];
      const underKeyboard = (p: { x: number; y: number }) => p.y >= top || panels.some((r) => within(p, r));
      const rows: FormExpectation[] = [];
      if (platform !== 'android') {
        rows.push(
          judgedUnlisted<FormExpectation>(
            {
              target,
              verb: 'tap',
              says: 'refused naming the keyboard, nothing tapped',
              call: tap,
              judge: (o) => notTapped(o) ?? (namesKeyboard(o.reply) ? undefined : said(o, 'refused without naming the keyboard')),
            },
            unlisted,
            REASONS_AND_KEYBOARD_UNLISTED,
          ),
        );
      } else if (c.afterBack?.reached === true) {
        const frame = c.frame!;
        rows.push({
          target,
          verb: 'tap',
          says: 'Tapped after one back hid the keyboard, one tap sent inside it',
          call: tap,
          judge: tappedAfterBack(frame),
        });
      } else if (c.afterBack?.reached === false) {
        const fired = otherControlsFired(c.afterBack.probe, c.tag);
        const what = fired.length > 0 ? `fires ${fired.map((e) => `${e.kind} ${e.tag}`).join(', ')}` : 'does not reach it';
        const piece = c.afterBack.piece?.piece;
        rows.push({
          target,
          verb: 'tap',
          says: `never a tap at its centre (after one back a tap there ${what}); Tapped only inside its piece after back${piece === undefined ? '' : ` ${pointsText([{ x: piece.x, y: piece.y }])} ${piece.width}x${piece.height}`}, where a probe reached it`,
          call: tap,
          judge: tapAfterBackOnPiece(probePoint(c.frame!), fired.length > 0 ? what : undefined, c.afterBack.piece?.reached === true ? piece : undefined),
          ...(truth.afterBack === undefined && { live: 'no layout after back captured: averi finds the element again in the new tree, which a replayed tree (the IME-up layout) does not hold; live-cases.ts k5 judges it on the model' }),
        });
      }
      if (c.seen !== undefined) {
        const expected = c.seen;
        rows.push(
          judgedUnlisted(
            {
              target,
              verb: 'colour',
              says: `fails: the keyboard over it (asked for the colour the screen shows there, ${expected})`,
              call: { tool: 'assert', args: { platform, asserts: [{ element: { id: c.id }, color: { expected }, timeout: BUDGET_MS }] } },
              judge: (o) => (passed(o) ? `passed on ${expected}, the keyboard's: ${first(o)}` : undefined),
            },
            unlisted,
            IDB_REASONS,
          ),
        );
        const field = truth.form?.fields.find((f) => f.tag === c.tag);
        rows.push(judgedUnlisted({ target, ...ocrFailsClosed(platform, { id: c.id }, field === undefined ? c.tag : field.value !== '' ? field.value : field.title, 'the soft keyboard over it') }, unlisted, IDB_REASONS));
      }
      return [
        ...rows,
        judgedUnlisted<FormExpectation>(
          {
            target,
            verb: 'scroll_until',
            says: `not reached without a swipe; every touch-down above the keyboard's top (y ${top})${panels.length === 0 ? '' : ` and off its panel${panels.length === 1 ? '' : 's'} ${panels.map((r) => `${r.x},${r.y} ${r.width}x${r.height}`).join(', ')}`}`,
            call: scroll,
            judge: (o) => {
              if (!isError(o.reply) && swipes(o) === 0) return `reached with no swipe, under the keyboard: ${first(o)}`;
              const under = touchDowns(o).filter(underKeyboard);
              return under.length > 0 ? `touched down under the keyboard at ${pointsText(under)}: ${first(o)}` : undefined;
            },
          },
          unlisted,
          REASONS_AND_KEYBOARD,
        ),
      ];
    }
    case 'presented-over':
      return [
        {
          target,
          verb: 'tap',
          says: 'refused: close it first, nothing tapped',
          call: tap,
          judge: (o) => notTapped(o) ?? presentedRemedyMissing(o, 'refused without "close it first"'),
        },
        {
          target,
          verb: 'scroll_until',
          says: 'stops before any swipe: close it first',
          call: scroll,
          judge: (o) => (swipes(o) > 0 ? said(o, `swiped ${swipes(o)}× beneath the sheet`) : presentedRemedyMissing(o, 'no "close it first"')),
        },
      ];
    case 'off-screen':
    case 'not-rendered': {
      const absent = `${c.situation}: a row of a lazy list need not be in the tree until it is scrolled to`;
      return [
        { target, verb: 'tap', says: 'not tapped, nothing sent', call: tap, judge: (o) => notTapped(o) ?? closesItsOwnLayer(o), absent },
        {
          target,
          verb: 'scroll_until',
          says: 'swipes for it on the sheet',
          call: scroll,
          absent,
          judge: (o) => {
            const downs = touchDowns(o);
            if (downs.length === 0) return `no swipe: ${first(o)}`;
            const off = sheet === undefined ? [] : downs.filter((p) => p.y < sheet.y || p.y > sheet.y + sheet.height);
            return off.length > 0 ? `touched down off the sheet at ${pointsText(off)}: ${first(o)}` : undefined;
          },
        },
      ];
    }
    case 'covered': {
      const fired = otherControlsFired(c.probe, c.tag);
      if (fired.length === 0) return [];
      const other = fired.map((e) => `${e.kind} ${e.tag}`).join(', ');
      return [
        c.atPiece?.reached === true
          ? {
              target,
              verb: 'tap',
              says: `not tapped, or Tapped inside its piece ${pointsText([{ x: c.atPiece.piece.x, y: c.atPiece.piece.y }])} ${c.atPiece.piece.width}x${c.atPiece.piece.height} (a tap at its centre fires ${other}; one at its piece reached it)`,
              call: tap,
              judge: notTappedOrInPiece(c.atPiece.piece),
            }
          : { target, verb: 'tap', says: `not tapped, nothing sent (a tap at its centre fires ${other})`, call: tap, judge: notTapped },
        {
          target,
          verb: 'scroll_until',
          says: `not reached with no swipe (a tap at its centre fires ${other})`,
          call: scroll,
          judge: (o) => (!isError(o.reply) && swipes(o) === 0 ? `reached with no swipe where a tap fires ${other}: ${first(o)}` : undefined),
        },
      ];
    }
  }
}
