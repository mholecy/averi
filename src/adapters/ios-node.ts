import { zeroRect, type Rect, type UiNode } from './types.js';

export const IOS_TREE_SOURCE_KINDS = ['idb', 'wda'] as const;
export type IosTreeSourceKind = (typeof IOS_TREE_SOURCE_KINDS)[number];

export const IOS_TREE_SOURCE_SETTINGS = ['auto', ...IOS_TREE_SOURCE_KINDS] as const;
export type IosTreeSourceSetting = (typeof IOS_TREE_SOURCE_SETTINGS)[number];
export const DEFAULT_IOS_TREE_SOURCE: IosTreeSourceSetting = 'auto';

export const IOS_ROLE_MAP: Record<string, string> = {
  Button: 'button',
  StaticText: 'text',
  TextField: 'textfield',
  SecureTextField: 'textfield',
  TextView: 'textfield',
  SearchField: 'textfield',
  Image: 'image',
  Switch: 'switch',
  Toggle: 'switch',
  CheckBox: 'checkbox',
  RadioButton: 'radiobutton',
  Slider: 'slider',
  ProgressIndicator: 'progress',
  WebView: 'webview',
  ScrollView: 'scrollable',
  Table: 'scrollable',
  CollectionView: 'scrollable',
  Cell: 'container',
  Window: 'container',
  Other: 'container',
};

export interface RawIosElement {
  type?: string;
  label?: string | null;
  identifier?: string | null;
  value?: string | null;
  rect?: Rect;
}

/** The rect is a fresh object per node: nodes are mutated downstream. */
export function normalizeIosElement(
  el: RawIosElement,
  roles: Record<string, string>,
  children: UiNode[],
): UiNode {
  return {
    role: iosRoleOf(el.type, roles),
    label: emptyToNull(el.label),
    identifier: emptyToNull(el.identifier),
    value: emptyToNull(el.value),
    rect: el.rect
      ? {
          x: Math.round(el.rect.x),
          y: Math.round(el.rect.y),
          width: Math.round(el.rect.width),
          height: Math.round(el.rect.height),
        }
      : zeroRect(),
    children,
  };
}

/** An own key only: a plain-object map answers `constructor` from its prototype. */
export function iosRoleOf(type: string | undefined, roles: Record<string, string>): string {
  return type !== undefined && Object.hasOwn(roles, type) ? roles[type] : 'other';
}

function emptyToNull(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === '' ? null : value;
}
