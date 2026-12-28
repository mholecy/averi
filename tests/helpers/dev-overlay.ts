type Attributes = Readonly<Record<string, string>>;

const SCREEN_HEIGHT = 2220;
const SCREEN = `[0,0][1080,${SCREEN_HEIGHT}]`;
const PLAIN: Attributes = {
  text: '', 'resource-id': '', class: 'android.view.ViewGroup', package: 'dev.averi.lab.rn', 'content-desc': '', checkable: 'false', checked: 'false', clickable: 'false', enabled: 'true',
  focusable: 'false', focused: 'false', scrollable: 'false', 'long-clickable': 'false', password: 'false', selected: 'false', bounds: SCREEN, 'drawing-order': '1', hint: '',
};

export const dumpNode = (attributes: Attributes, ...children: readonly string[]): string =>
  `<node ${Object.entries({ ...PLAIN, ...attributes }).map(([name, value]) => `${name}="${value}"`).join(' ')}>${children.join('')}</node>`;

export const TARGET = 'lab.rn-dev.T';
export const FIELD = 'lab.rn-dev.F';
export const OVERLAY_VIEW: Attributes = { class: 'android.view.View' };
export const overlayLayer = (...children: readonly string[]): string => dumpNode({ 'drawing-order': '2' }, ...children);
export const DEV_OVERLAY = overlayLayer(dumpNode(OVERLAY_VIEW));

/** The shape of a React Native development build on API 37: its DebuggingOverlay is drawn last and listed first. */
export function devBuildDump({ layers = [DEV_OVERLAY], after = [], targetY = 600 }: { layers?: readonly string[]; after?: readonly string[]; targetY?: number } = {}): string {
  const row = (top: number, height: number, attributes: Attributes): string[] =>
    top < SCREEN_HEIGHT ? [dumpNode({ bounds: `[55,${top}][1025,${top + height}]`, ...attributes })] : [];
  const rows = [
    ...row(targetY - 200, 100, { class: 'android.widget.TextView', text: 'Sign in', 'drawing-order': '1' }),
    ...row(targetY, 132, { 'resource-id': TARGET, 'content-desc': 'Continue', clickable: 'true', focusable: 'true', 'drawing-order': '2' }),
    ...row(targetY + 200, 132, { class: 'android.widget.EditText', 'resource-id': FIELD, clickable: 'true', focusable: 'true', 'drawing-order': '3' }),
  ];
  const app = dumpNode({}, dumpNode({}, dumpNode({ class: 'android.widget.ScrollView', scrollable: 'true' }, dumpNode({}, ...rows))));
  const root = dumpNode({ class: 'android.widget.FrameLayout' }, ...layers, app, ...after);
  return `<hierarchy rotation="0">${dumpNode({ class: 'android.widget.FrameLayout' }, root)}</hierarchy>`;
}
