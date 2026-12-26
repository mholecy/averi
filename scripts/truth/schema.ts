import type { Platform, SourceKind } from '../differential/corpus.js';

/** Rects are in the tree's units: points on iOS, screen pixels on Android. */

export type Declared = 'open' | 'presented-over' | 'covered';

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface CatalogTarget {
  tag: string;
  color: string;
  slot: number;
  in?: 'layer';
  declared: Declared;
  /** Drawn on its coloured control: rows ask by this text, and `drawn` is measured over `<tag>.box`. */
  text?: string;
  /** As `text`, for an icon whose accessibility label this is; never set with `text`. */
  label?: string;
  /** An id of LabState.scrollViews. */
  scrollView?: string;
  format?: FieldFormat;
  /** The app may lay out no frame for it at launch, as for a lazy list's card before it scrolls in. */
  mayBeAbsent?: true;
  /** Set with `mayBeAbsent`: the way to scroll for a target that has no frame to tell it from. */
  toward?: Direction;
}

export const FAMILIES = ['base', 'presented', 'forms', 'edges', 'bars', 'false-covers', 'text', 'react-native', 'held', 'views', 'keypad'] as const;
export type Family = (typeof FAMILIES)[number];

export const LAB_APPS = ['native', 'react-native'] as const;
export type LabApp = (typeof LAB_APPS)[number];

export function parseLabApp(value: string | undefined): LabApp {
  const app = value ?? 'native';
  if (!(LAB_APPS as readonly string[]).includes(app)) throw new Error(`no lab app ${app} (${LAB_APPS.join(', ')})`);
  return app as LabApp;
}

export const appOf = (family: Family | undefined): LabApp => (family === 'react-native' ? 'react-native' : 'native');

export const labId = (cell: string, tag: string) => `lab.${cell}.${tag}`;

export const labSelector = (cell: string, tag: string) => `id:"${labId(cell, tag)}"`;

export interface CatalogCell {
  id: string;
  /** Set by scripts/truth/catalog.ts, never written in a family file. */
  family?: Family;
  layer: string;
  targets: CatalogTarget[];
  form?: CatalogForm;
  /** Merged into the `app.ios` / `app.android` of the averi.yaml that golden replays the cell under. */
  config?: CellConfig;
  platforms?: Platform[];
  /** Unset: captured under any mode. */
  navigation?: NavigationMode;
  /** Set by hand on the device before the capture: no adb command switches Gboard to floating. */
  ime?: 'floating';
  held?: HeldSpec;
  keypad?: KeypadSpec;
}

export interface HeldSpec {
  bareMs: number;
  spinnerMs?: number;
}

export interface KeypadSpec {
  motion: 'none' | 'shuffle' | 'slide';
  afterMs?: number;
  slideMs?: number;
}

export interface CellConfig {
  ios?: Record<string, unknown>;
  android?: Record<string, unknown>;
}

export type FieldKind = 'text' | 'email' | 'iban' | 'amount' | 'pin' | 'country';

/** The lab apps each spell these rules, and must agree: Forms.kt, Forms.swift and fixtures/apps/rn/src/format.ts. */
export type FieldFormat = 'group4' | 'thousands' | 'date' | 'group4eager' | 'phone3';

export interface Message {
  text: string;
  id: string;
}

export interface CatalogField {
  tag: string;
  kind: FieldKind;
  title: string;
  titleId?: string;
  fieldId?: string;
  placeholder?: string;
  prefill?: string;
  format?: FieldFormat;
  /** Only what the field shows is formatted, the model keeps the typed text. Compose only. */
  formatIn?: 'display';
  /** Text the field puts in itself when it takes the focus while empty. */
  focusInsert?: string;
  keys?: 'refused';
  /** Unset: `Required`, identified `lab.<cell>.<tag>_error`. */
  error?: Message;
}

export interface CatalogForm {
  title: string;
  /** Drawn as the navigation bar's principal item; a tap on it ends the editing. */
  titleId?: string;
  floatingTitles?: boolean;
  fields: CatalogField[];
  submit: { tag: string; title: string; pinned?: boolean };
  screenError?: Message;
  submitOnAppear?: boolean;
  focus?: string;
  picker?: {
    field: string;
    title: string;
    open?: boolean;
    rows: { code: string; name: string }[];
    probe?: string[];
  };
}

export interface Catalog {
  version: number;
  note?: string;
  cells: CatalogCell[];
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Insets {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** Written by the lab apps: fixtures/apps/ios/AveriLab/Lab.swift#LabState and the Android Lab.kt must agree with it. */
export interface LabState {
  cell: string;
  /** The layer is presented and its animation has had time to finish. */
  ready: boolean;
  screen: Rect;
  /** Screenshot pixels per tree unit: 1 on Android. */
  scale: number;
  /** Android's pixels per dp. */
  density?: number;
  frames: Record<string, Rect>;
  /**
   * `at` is in seconds since the epoch. A touch's `tag` is `x,y` in the tree's units; an empty `focus` tag means that
   * no field has it.
   */
  events: (ProbeEvent & { at: number })[];
  fields?: Record<string, FieldState>;
  focus?: string | null;
  keyboard?: KeyboardState | null;
  submits?: { at: number; valid: boolean; values: Record<string, string> }[];
  safeArea?: Insets;
  scrollViews?: Record<string, Rect>;
  chrome?: Record<string, Rect>;
  /** Also holds `carousel.index`, the card under the carousel's centre, which is no scroll view's id. */
  offsets?: Record<string, number>;
  strokes?: Stroke[];
  /** Not the app's: when the harness read the state, in seconds since the epoch. */
  readAt?: number;
  /** Not the app's: the raw answer to averi's touchable query. */
  imeTouchable?: string | { error: string };
}

/**
 * From where it left rest to where it came to rest: a drag and its fling are one stroke. `at` is in seconds since the
 * epoch.
 */
export interface Stroke {
  view: string;
  from: number;
  to: number;
  at: number;
}

/** As the app's model holds it, not as a tree reports it. */
export interface FieldState {
  value: string;
  focused: boolean;
  error: Message | null;
}

export interface KeyboardState {
  frame: Rect;
  visible: boolean;
  field: string | null;
}

/** `statusbar`: iOS asked a scroll view to go to its top, as a tap on the status bar makes it do. */
export type EventKind = 'tap' | 'dismissed' | 'button' | 'focus' | 'submit' | 'select' | 'touch' | 'tab' | 'phase' | 'screen' | 'jump' | 'statusbar';

export interface ProbeEvent {
  kind: EventKind;
  tag: string;
}

export interface TargetTruth {
  tag: string;
  id: string;
  text?: string;
  label?: string;
  color: string;
  declared: Declared;
  frame: Rect;
  /** A raw tap at the frame's centre fired the target's action. */
  reached: boolean;
  /** Everything else that tap made the app log. */
  probe: ProbeEvent[];
  /** The fraction of the frame painted `color`. */
  drawn: number;
  /** The colour most of the frame shows, `#RRGGBB`. */
  seen: string;
  geometry?: Geometry;
  visible?: Rect | null;
  /** The largest part of `visible` clear of the system bands and the chrome. */
  piece?: Rect | null;
  scrollView?: string;
  /** Per raw tree, whether it lists the target's node. Absent: held to be listed. */
  listed?: Partial<Record<SourceKind, boolean>>;
  /** The same for a text target's string, which may be missing while its box is listed. */
  textListed?: Partial<Record<SourceKind, boolean>>;
  /** Absent when not probed: the piece's centre is the frame's, or there is no piece. */
  reachedAtPiece?: boolean;
  unprobed?: string;
}

export type AbsentTarget = Pick<TargetTruth, 'tag' | 'id' | 'text' | 'label' | 'color' | 'declared' | 'scrollView' | 'textListed'> & {
  listed: Partial<Record<SourceKind, boolean>>;
  toward?: CatalogTarget['toward'];
};

export type Geometry =
  | 'whole'
  | 'partly-centre-in'
  | 'centre-out'
  | 'sliver'
  | 'outside-scroll-view'
  | 'off-screen'
  | 'status-band'
  | 'nav-band'
  | `under-chrome:${string}`
  | 'band-overlap:status'
  | 'band-overlap:nav'
  | `chrome-overlap:${string}`;

export interface CellTruth {
  cell: string;
  layer: string;
  device: string;
  screen: { width: number; height: number };
  scale: number;
  targets: TargetTruth[];
  absent?: AbsentTarget[];
  form?: FormTruth;
  safeArea?: Insets;
  scrollViews?: Record<string, Rect>;
  chrome?: Record<string, Rect>;
  config?: CellConfig;
  navigation?: NavigationMode;
  /** File beside the truth: an ImeCapture. */
  ime?: string;
  /** File beside the truth: `dumpsys window displays` with the IME down, whatever the capture. */
  displays?: string;
  /** File beside the truth: the answer to WINDOW_MANAGER_WORD. */
  windows?: string;
  /** The screen after one `back` hid the IME, as files beside the truth. */
  afterBack?: { state: string; trees: Partial<Record<SourceKind, string>> };
}

/** `hidden` is after one `input keyevent 4`; its `dumpsys window displays` is CellTruth.displays. */
export interface ImeCapture {
  shown: ImeReadings;
  hidden: ImeWitness;
}

export interface ImeWitness {
  /** `dumpsys input_method | grep -m1 -w mInputShown`. */
  inputShown: string;
  /** `dumpsys input_method | grep -m1 -w mInputShown; dumpsys window InputMethod | grep -F 'touchable region='; true`. */
  touchable: string;
}

export interface ImeReadings extends ImeWitness {
  displays: string;
}

export type NavigationMode = 'three-button' | 'two-button' | 'gesture';

export type Situation = 'open' | 'under-keyboard' | 'covered' | 'presented-over' | 'off-screen' | 'not-rendered';

export interface ControlTruth {
  tag: string;
  id: string;
  kind: 'field' | 'button' | 'row';
  frame?: Rect;
  situation: Situation;
  reached: boolean;
  probe: ProbeEvent[];
  seen?: string;
  /** An Android control under the IME, tapped again after one `back` hid it. */
  afterBack?: {
    reached: boolean;
    probe: ProbeEvent[];
    piece?: PieceProbe;
  };
  /** A `covered` control tapped at the centre of its uncovered piece, where that is not the frame's. */
  atPiece?: PieceProbe;
}

export interface PieceProbe {
  piece: Rect;
  reached: boolean;
}

export interface FieldTruth extends FieldState {
  tag: string;
  id: string;
  kind: FieldKind;
  title: string;
  titleId: string;
  frame: Rect;
  errorFrame?: Rect;
  titleFrame?: Rect;
}

export interface FormTruth {
  fields: FieldTruth[];
  controls: ControlTruth[];
  /** `panels`: what a floating Android IME takes touches in beyond the band that the app hears of. */
  keyboard: { frame: Rect; field: string | null; panels?: Rect[] } | null;
  screenError: (Message & { frame: Rect }) | null;
  submits: { valid: boolean }[];
  sheet?: Rect;
  /** `reached`: a tap on it ended the editing. */
  title?: { id: string; frame: Rect; reached: boolean; probe: ProbeEvent[] };
}

/** Not 1: a frame's edge pixels may be antialiased. */
export const DRAWN = 0.95;
export const pct = (f: number) => `${Math.round(f * 100)}%`;

/** The text of src/adapters/android-wm.ts#FOCUSED_WINDOW_COMMAND; tests hold the two equal. */
export const WINDOW_MANAGER_WORD = "dumpsys window displays | grep -E 'mCurrentFocus=|DisplayFrames w='; dumpsys window windows";
