import { everyNode, labelOf, rectCentre, type Rect, type SystemAlert, type UiNode } from './types.js';

/**
 * iOS's "Open in “App”?" alert, raised over SpringBoard. idb lists it with no Alert type, so there it is recognised by
 * shape and by title; WDA lists a typed Alert.
 * docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md, amendment D54
 */

/** A single space, in both sources. */
export const SPRINGBOARD_LABEL = ' ';

/** With iOS's curly quotes; English only, as iOS localises the words. */
const OPEN_IN = /^Open in “.+”\?$/;

const MAX_IDB_BUTTONS = 4;

export interface IdbAlertElement {
  type?: string;
  AXLabel?: string | null;
  AXUniqueId?: string | null;
  frame?: Rect;
}

/** A candidate only: another SpringBoard prompt can have this shape, so titleAsksToOpen must pass its title too. */
export function alertShapeInIdb(elements: readonly IdbAlertElement[]): SystemAlert | undefined {
  const app = elements.find((e) => e.type === 'Application');
  if (app?.AXLabel !== SPRINGBOARD_LABEL) return undefined;
  const rest = elements.filter((e) => e !== app);
  if (!rest.every((e) => e.type === 'StaticText' || e.type === 'Button')) return undefined;
  const title = rest.find((e) => e.type === 'StaticText')?.AXLabel;
  if (typeof title !== 'string' || title === '') return undefined;
  const buttons = rest.filter((e) => e.type === 'Button');
  if (buttons.length === 0 || buttons.length > MAX_IDB_BUTTONS) return undefined;
  const listed: SystemAlert['buttons'][number][] = [];
  for (const b of buttons) {
    if (typeof b.AXLabel !== 'string' || b.AXLabel === '' || b.frame === undefined) return undefined;
    listed.push({ label: b.AXLabel, centre: rectCentre(b.frame) });
  }
  return { title, buttons: listed };
}

export function titleAsksToOpen(title: string, appNames: readonly string[]): boolean {
  return namesApp(title, appNames) || OPEN_IN.test(title);
}

/** The first alert layer that holds a title and a button: an app-switcher card can hold a hidden one before it. */
export function alertInWda(tree: UiNode): SystemAlert | undefined {
  if (tree.label !== SPRINGBOARD_LABEL) return undefined;
  for (const layer of everyNode(tree)) {
    if (layer.presentation !== 'alert') continue;
    const alert = alertOfLayer(layer);
    if (alert !== undefined) return alert;
  }
  return undefined;
}

function alertOfLayer(layer: UiNode): SystemAlert | undefined {
  const inside = [...everyNode(layer)];
  const title = labelOf(inside.find((n) => n.presentationElement === true)) ?? labelOf(inside.find((n) => n.role === 'text' && labelOf(n) !== undefined));
  if (title === undefined) return undefined;
  const buttons = inside.filter((n) => n.role === 'button' && n.hidden !== true && labelOf(n) !== undefined).map((b) => ({ label: b.label!, centre: rectCentre(b.rect) }));
  return buttons.length === 0 ? undefined : { title, buttons };
}

/** The English form alone is not enough here: its quoted name may be another app's. */
export function namesApp(title: string, appNames: readonly string[]): boolean {
  return appNames.some((name) => name.trim() !== '' && title.includes(name));
}
