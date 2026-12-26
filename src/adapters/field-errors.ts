import type { UiNode } from './types.js';

/**
 * iOS trees tie a validation message to its field in two ways: the field's own identifier on a text below it, or an
 * identifier of its own ending in `error`, placed by geometry. A design system may give every field and title one
 * shared identifier, so a text overlapping such a field is a title, and an error lies above the next such field.
 */

export function attachFieldErrors(nodes: Iterable<UiNode>): void {
  const inputs: UiNode[] = [];
  const texts: UiNode[] = [];
  for (const n of nodes) {
    if (n.role === 'textfield') inputs.push(n);
    else if (n.role === 'text' && n.identifier !== null && n.label !== null) texts.push(n);
  }
  const fields = inputs.filter((f) => f.identifier !== null);
  const titles = new Set<UiNode>();
  for (const field of fields) {
    for (const t of texts) if (t.identifier === field.identifier && t.rect.y < bottom(field) && bottom(t) > field.rect.y) titles.add(t);
  }
  for (const field of fields) {
    const next = nearest(
      fields.filter((f) => f !== field && f.identifier === field.identifier && f.rect.y >= bottom(field)),
      (f) => f.rect.y,
    );
    const error = nearest(
      texts.filter(
        (t) =>
          t.identifier === field.identifier &&
          t.rect.y >= bottom(field) &&
          !titles.has(t) &&
          (next === undefined || t.rect.y < next.rect.y),
      ),
      (t) => t.rect.y,
    );
    if (error !== undefined) field.error = error.label!;
  }
  const messages = new Map<UiNode, UiNode>();
  for (const t of texts) {
    if (!ERROR_IDENTIFIER.test(t.identifier!)) continue;
    const field = fieldAbove(t, inputs);
    if (field === undefined || field.error !== undefined) continue;
    const held = messages.get(field);
    if (held === undefined || t.rect.y < held.rect.y) messages.set(field, t);
  }
  for (const [field, t] of messages) field.error = t.label!;
}

/**
 * The nearest field above in the message's column. A field that reaches past the message's top means the message lies
 * inside it, so it pairs with none.
 */
function fieldAbove(message: UiNode, fields: UiNode[]): UiNode | undefined {
  const top = message.rect.y;
  const column = fields.filter((f) => overlapX(f, message) > 0);
  let field: UiNode | undefined;
  for (const f of column) {
    if (bottom(f) > top) continue;
    if (field === undefined || bottom(f) > bottom(field)) field = f;
    else if (bottom(f) === bottom(field) && overlapX(f, message) > overlapX(field, message)) field = f;
  }
  if (field === undefined) return undefined;
  const above = field;
  if (top - bottom(above) > Math.max(MAX_GAP, above.rect.height)) return undefined;
  const between = column.some((f) => f !== above && f.rect.y >= bottom(above) && f.rect.y < top);
  return between ? undefined : above;
}

const ERROR_IDENTIFIER = /[._-]error$/i;

/** In pt. Keeps a screen-level error state from being read as a distant field's. */
const MAX_GAP = 24;

const overlapX = (a: UiNode, b: UiNode): number =>
  Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width) - Math.max(a.rect.x, b.rect.x);

const bottom = (n: UiNode): number => n.rect.y + n.rect.height;

function nearest(nodes: UiNode[], distance: (n: UiNode) => number): UiNode | undefined {
  let best: UiNode | undefined;
  for (const n of nodes) if (best === undefined || distance(n) < distance(best)) best = n;
  return best;
}
