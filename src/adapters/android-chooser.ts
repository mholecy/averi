import { defaultDisplayFocus } from './android-wm.js';
import { everyNode, labelOf, rectCentre, type ChooserApp, type ChooserButton, type ChooserSheet, type UiNode } from './types.js';

/**
 * Android's "Open with" chooser: `am start` reports it as a plain start. No app can own these packages, so a match is
 * always the platform's. docs/adr/0041-an-android-link-names-the-chooser-in-front.md
 */

const CHOOSER_PACKAGES: ReadonlySet<string> = new Set(['android', 'com.android.intentresolver']);

const CHOOSER_CLASS = /\.(?:Resolver|Chooser)Activity$/;

const isChooser = (component: string): boolean => {
  const [pkg, cls] = component.split('/') as [string, string];
  return CHOOSER_PACKAGES.has(pkg) && CHOOSER_CLASS.test(cls);
};

/**
 * The focused activity wins over the focused window: right after a start the window still lags (`null`, or the old
 * one).
 */
export function chooserInFocus(dump: string): string | undefined {
  const { app, window } = defaultDisplayFocus(dump);
  const component = app ?? window;
  return component !== undefined && isChooser(component) ? component : undefined;
}

/**
 * The same advice as interact/app-holder-text.ts#appHolderText: this layer may not import upward, so keep the two in
 * step.
 */
const REFUSAL_ADVICE =
  'Take a ui_snapshot, tap the app you mean, then its "Just once" button if it shows one (never "Always": it changes ' +
  "the device's default for the intent it answers); press_key back drops the chooser. averi taps nothing itself.";

export function chooserAlsoInFront(component: string): string {
  return `Android's chooser (${component}) is also in front. ${REFUSAL_ADVICE}`;
}

/**
 * Accepts only the measured layout, by resource id. An `icon` or `text1` outside the list is AOSP's
 * `resolver_list_with_default`, which shows a preselected app above the list: quoting the rows alone would hide it.
 */
export function chooserSheet(tree: UiNode): ChooserSheet | undefined {
  const nodes = [...everyNode(tree)];
  const lists = withId(nodes, 'resolver_list');
  if (lists.length !== 1) return undefined;
  const list = lists[0];
  const inList = new Set(everyNode(list));
  if (nodes.some((n) => !inList.has(n) && (n.identifier === 'icon' || n.identifier === 'text1'))) return undefined;
  const once = buttonOf(nodes, 'button_once');
  const always = buttonOf(nodes, 'button_always');
  if (once === undefined || always === undefined || list.children.length === 0) return undefined;
  const apps: ChooserApp[] = [];
  for (const row of list.children) {
    const inRow = [...everyNode(row)];
    const [text1, ...moreText1] = withId(inRow, 'text1');
    const text2 = withId(inRow, 'text2');
    const label = labelOf(text1);
    if (label === undefined || moreText1.length > 0 || text2.length > 1) return undefined;
    const detail = labelOf(text2[0]);
    apps.push({ label, ...(detail !== undefined && { detail }), centre: rectCentre(row.rect) });
  }
  const titles = withId(nodes, 'title');
  const title = titles.length === 1 ? labelOf(titles[0]) : undefined;
  return { ...(title !== undefined && { title }), apps, once, always };
}

const withId = (nodes: readonly UiNode[], id: string): UiNode[] => nodes.filter((n) => n.identifier === id);

function buttonOf(nodes: readonly UiNode[], id: string): ChooserButton | undefined {
  const buttons = withId(nodes, id);
  const label = labelOf(buttons[0]);
  if (buttons.length !== 1 || label === undefined) return undefined;
  return { label, centre: rectCentre(buttons[0].rect), disabled: buttons[0].disabled === true };
}
