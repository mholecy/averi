import { readFile } from 'node:fs/promises';
import type { Round } from '../../scripts/perf/keyboard-rounds.js';
import { parseUiautomatorXml } from '../../src/adapters/android-tree-dialect.js';
import { panelsBeyond, touchableRead, type TouchableRead } from '../../src/adapters/android-wm.js';
import type { KeyboardPanels, Rect, UiNode } from '../../src/adapters/types.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';

export { drawnOverStrip };

export const parseDump = (xml: string): UiNode => parseUiautomatorXml(xml, drawnOverStrip);

export const zeroAreaView = (id: string, x: number, y: number): string =>
  `<node index="0" text="" resource-id="${id}" class="android.view.ViewGroup" package="dev.averi.lab" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[${x},${y}][${x},${y}]" />`;

/** Trimmed from a real `uiautomator dump /dev/tty`. */
export const UIAUTOMATOR_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="md.bank.app" content-desc="" bounds="[0,0][1080,2400]">
    <node index="0" text="" resource-id="md.bank.app:id/pin_keyboard" class="android.view.ViewGroup" package="md.bank.app" content-desc="PIN keyboard" bounds="[0,1200][1080,2400]">
      <node index="0" text="1" resource-id="md.bank.app:id/pin_key_1" class="android.widget.Button" package="md.bank.app" content-desc="" bounds="[0,1200][360,1500]"/>
      <node index="1" text="2" resource-id="md.bank.app:id/pin_key_2" class="android.widget.Button" package="md.bank.app" content-desc="" bounds="[360,1200][720,1500]"/>
    </node>
    <node index="1" text="user@bank.md" resource-id="md.bank.app:id/username_field" class="android.widget.EditText" package="md.bank.app" content-desc="" bounds="[100,400][980,520]"/>
    <node index="2" text="Log in" resource-id="" class="android.widget.TextView" package="md.bank.app" content-desc="" bounds="[100,600][980,700]"/>
  </node>
</hierarchy>
UI hierchary dumped to: /dev/tty`;

/** Captured on API 33. */
export const INPUT_SHOWN_LINE = (shown: boolean) =>
  `  mShowRequested=${shown} mShowExplicitlyRequested=false mShowForced=false mInputShown=${shown}\n`;

/** Captured on a Pixel_3a AVD, API 33, 1080x2220 portrait: docs/bugs/2026-10-05-android-floating-gboard-keyboard.md. */
export const GBOARD = {
  /** The panel is drawn at about x 359-1040, y 1269-1912: the IME inset is only the 132-px collapse strip. */
  floating: {
    displays:
      '    mIsImeShowing=true\n' +
      '        InsetsSource type=ITYPE_IME frame=[0,2088][1080,2220] visibleFrame=[0,2088][1080,2220] visible=true\n',
    touchable:
      '  mShowRequested=true mShowExplicitlyRequested=true mShowForced=false mInputShown=true\n' +
      '  touchable region=SkRegion((359,1269,1040,1912)(0,2088,1080,2220))\n',
  },
  docked: {
    displays:
      '        InsetsSource type=ITYPE_IME frame=[0,1398][1080,2220] visibleFrame=[0,1398][1080,2220] visible=true\n',
    touchable:
      '  mShowRequested=true mShowExplicitlyRequested=false mShowForced=false mInputShown=true\n' +
      '  touchable region=SkRegion((0,1398,1080,2220))\n',
  },
  /** Hidden by `back`, the region is not empty: the collapsed strip stays. */
  hidden: {
    displays:
      '        InsetsSource type=ITYPE_IME frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false\n',
    touchable:
      '  mShowRequested=false mShowExplicitlyRequested=false mShowForced=false mInputShown=false\n' +
      '  touchable region=SkRegion((0,2088,1080,2220))\n',
  },
  /** The first read after a landscape keyboard, back in portrait: the region is stale, in landscape coordinates. */
  staleLandscape: {
    touchable:
      '  mShowRequested=false mShowExplicitlyRequested=false mShowForced=false mInputShown=false\n' +
      '  touchable region=SkRegion((0,948,2220,1080))\n',
  },
} as const;

export const GBOARD_PANEL = { x: 359, y: 1269, width: 681, height: 643 } as const;
export const GBOARD_STRIP = { x: 0, y: 2088, width: 1080, height: 132 } as const;

export function admitted(band: Rect, read: TouchableRead | string): KeyboardPanels {
  const touchable = typeof read === 'string' ? touchableRead(read) : read;
  const { panels, refused } = panelsBeyond(band, touchable);
  return { panels, whole: refused === undefined, witness: touchable.witness };
}

/**
 * After docs/bugs/2026-10-09-android-compose-button-text-refused-as-under-its-own-button.md (API 33). A Compose
 * `Button` is dumped as a wrapper holding its label text and, after it, an unlabelled clickable `android.widget.Button`
 * of the same x and width. Nodes no capture holds are filled in.
 */
export const COMPOSE = {
  login: screenXml(`
    <node class="android.widget.TextView" text="Logged out" bounds="[66,700][1014,780]" />
    <node class="android.view.View" resource-id="auth.logged_out.login" bounds="[44,1397][1036,1529]">
      <node class="android.widget.TextView" text="LOGIN" bounds="[481,1438][599,1487]" />
      <node class="android.widget.Button" bounds="[44,1402][1036,1523]" />
    </node>`),
  signIn: screenXml(`
    <node class="android.view.View" resource-id="welcome.sign_in" bounds="[44,1803][1036,1935]">
      <node class="android.widget.TextView" text="SIGN IN" bounds="[469,1844][612,1893]" />
      <node class="android.widget.Button" bounds="[44,1808][1036,1929]" />
    </node>`),
  discard: screenXml(`
    <node class="android.view.View" bounds="[110,880][970,1360]">
      <node class="android.widget.TextView" text="Discard the payment?" bounds="[166,940][914,1000]" />
      <node class="android.view.View" resource-id="swift_payment.form.keep_editing_button" bounds="[262,1187][638,1319]">
        <node class="android.widget.TextView" text="KEEP EDITING" bounds="[300,1228][600,1277]" />
        <node class="android.widget.Button" bounds="[262,1192][638,1313]" />
      </node>
      <node class="android.view.View" resource-id="swift_payment.form.discard_button" bounds="[638,1187][914,1319]">
        <node class="android.widget.TextView" text="DISCARD" bounds="[688,1228][864,1277]" />
        <node class="android.widget.Button" bounds="[638,1192][914,1313]" />
      </node>
    </node>`),
  noThanks: screenXml(`
    <node class="android.view.View" resource-id="promo.no_thanks" bounds="[44,1956][1036,2088]">
      <node class="android.widget.TextView" text="No thanks" bounds="[450,1995][631,2050]" />
      <node class="android.widget.Button" bounds="[44,1967][1036,2077]" />
    </node>`),
  accountDetail: screenXml(`
    <node class="android.view.View" scrollable="true" bounds="[0,825][1080,2220]">
      ${row(2, 951, 'Loan repayment, 17.12.2025', '+493.00 EUR', 'LR')}
      ${row(7, 1830, 'Card payment, 15.12.2025', '-12.00 EUR', 'CP')}
    </node>
    <node class="android.view.View" bounds="[66,1840][1014,2088]">
      <node class="android.view.View" resource-id="nav.tab_home" bounds="[102,1876][321,2052]">
        <node class="android.view.View" content-desc="Home" bounds="[173,1926][250,2003]" />
      </node>
    </node>`),
} as const;

function row(n: number, y: number, what: string, amount: string, initials: string): string {
  const bounds = (left: number, top: number, width: number, height: number) => `[${left},${y + top}][${left + width},${y + top + height}]`;
  return `<node class="android.view.View" resource-id="transactions.list.row_${n}" bounds="${bounds(66, 0, 948, 143)}">
        <node class="android.view.View" content-desc="${what}, ${amount}" bounds="${bounds(66, 0, 948, 143)}" />
        <node class="android.view.View" bounds="${bounds(116, 28, 88, 88)}">
          <node class="android.widget.TextView" text="${initials}" bounds="${bounds(136, 48, 48, 49)}" />
        </node>
        <node class="android.widget.TextView" text="${what.split(',')[0]}" bounds="${bounds(254, 47, 298, 49)}" />
        <node class="android.widget.TextView" text="${amount}" bounds="${bounds(736, 47, 228, 49)}" />
        <node class="android.widget.Button" bounds="${bounds(66, 0, 948, 143)}" />
      </node>`;
}

function screenXml(body: string): string {
  return `<hierarchy rotation="0">
<node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="android.view.View" bounds="[0,0][1080,2220]">${body}
  </node>
</node>
</hierarchy>`;
}

/** The api36 fixture is a freshly booted AVD that has shown no keyboard, so its insets list has no ime entry. */
export const dumpsys = (name: string) => readFile(new URL(`../fixtures/dumpsys-window-displays-${name}.txt`, import.meta.url), 'utf8');

export const STATUS_33 = (frame: string, visible = 'true') => `        InsetsSource type=ITYPE_STATUS_BAR frame=${frame} visible=${visible} insetsRoundedCornerFrame=false`;
export const STATUS_36 = (frame: string, visible = 'true') =>
  `        InsetsSource id=ab460000 type=statusBars frame=${frame} visible=${visible} flags= sideHint=TOP boundingRects=null`;
export const NAV_33 = (frame: string, visible = 'true') => `        InsetsSource type=ITYPE_NAVIGATION_BAR frame=${frame} visible=${visible} insetsRoundedCornerFrame=false`;
export const STATUS_33_SHOWN = '        InsetsSource type=ITYPE_STATUS_BAR frame=[0,0][1080,66] visible=true insetsRoundedCornerFrame=false';
export const display = (frames: string, ...l: string[]) => `${frames}\n    mInsetsState:\n${l.join('\n')}\n    InsetsSourceProviders:\n`;

export const displaysLine = ([, state, band]: Round): string =>
  state === 'shown' && band !== null
    ? `        InsetsSource type=ITYPE_IME frame=[${band[0]},${band[1]}][${band[0] + band[2]},${band[1] + band[3]}] visibleFrame=[${band[0]},${band[1]}][${band[0] + band[2]},${band[1] + band[3]}] visible=true\n`
    : '        InsetsSource type=ITYPE_IME frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false\n';
