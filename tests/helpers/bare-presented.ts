import { readFileSync } from 'node:fs';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { parseDump } from './android-dumps.js';

/**
 * BARE trees whose root the source marks presented (ui-tree/bare-tree.ts#listsPresentedAlone), each through the real
 * parser of its source, fresh at every call: the measured empty idb sheet, the same sheet with a spinner, and an
 * Android floating dialog window (marked `dialog` by adapters/android-tree-dialect.ts#presentedWindow: it floats off
 * both of the screen's edges) empty or holding a lone ProgressBar. A spinner in a presented layer is a layer still
 * loading, so its bare sentences keep the loading wording; the empty ones say the presented layer.
 */

const SHEET_JSON = readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/sheet-medium-edges.idb.json', import.meta.url), 'utf8');

/** idb's read of a medium sheet over a scrolled host, measured: the Application and the sheet's two dismiss regions alone. */
export const emptySheet = (): UiNode => parseIdbDescribeAll(SHEET_JSON);

/**
 * The same read with SwiftUI's ProgressView as idb lists it (adapters/ios-tree-source.ts#idbSpinner: an unlabelled
 * `GenericElement` with the `UpdatesFrequently` trait, 20×20), centred on the sheet.
 */
export const spinnerSheet = (): UiNode =>
  parseIdbDescribeAll(
    JSON.stringify([
      ...(JSON.parse(SHEET_JSON) as unknown[]),
      { type: 'GenericElement', AXLabel: null, AXUniqueId: null, AXValue: '1', traits: ['UpdatesFrequently', 'Scrollable'], frame: { x: 191, y: 640, width: 20, height: 20 } },
    ]),
  );

const PKG = 'sk.example.app';

/** A floating dialog window as uiautomator dumps it — the lab's AlertDialog bounds on 1080x2220 — over `content`. */
const dialogWindow = (content: string): UiNode =>
  parseDump(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[155,851][925,1368]">
    <node index="0" text="" resource-id="android:id/content" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[155,851][925,1368]">${content}</node>
  </node>
</hierarchy>`);

/** The dialog window with nothing of its own listed. */
export const emptyDialog = (): UiNode => dialogWindow('');

/** The dialog window holding a lone, unlabelled ProgressBar. */
export const spinnerDialog = (): UiNode =>
  dialogWindow(`<node index="0" text="" resource-id="" class="android.widget.ProgressBar" package="${PKG}" content-desc="" bounds="[490,1060][590,1160]"/>`);
