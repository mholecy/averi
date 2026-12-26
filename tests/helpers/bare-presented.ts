import { readFileSync } from 'node:fs';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { parseDump } from './android-dumps.js';

const SHEET_JSON = readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/sheet-medium-edges.idb.json', import.meta.url), 'utf8');

/** idb's read of a medium sheet over a scrolled host, as measured. */
export const emptySheet = (): UiNode => parseIdbDescribeAll(SHEET_JSON);

/** The same read with SwiftUI's ProgressView as idb lists it. */
export const spinnerSheet = (): UiNode =>
  parseIdbDescribeAll(
    JSON.stringify([
      ...(JSON.parse(SHEET_JSON) as unknown[]),
      { type: 'GenericElement', AXLabel: null, AXUniqueId: null, AXValue: '1', traits: ['UpdatesFrequently', 'Scrollable'], frame: { x: 191, y: 640, width: 20, height: 20 } },
    ]),
  );

const PKG = 'sk.example.app';

const dialogWindow = (content: string): UiNode =>
  parseDump(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[155,851][925,1368]">
    <node index="0" text="" resource-id="android:id/content" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[155,851][925,1368]">${content}</node>
  </node>
</hierarchy>`);

export const emptyDialog = (): UiNode => dialogWindow('');

export const spinnerDialog = (): UiNode =>
  dialogWindow(`<node index="0" text="" resource-id="" class="android.widget.ProgressBar" package="${PKG}" content-desc="" bounds="[490,1060][590,1160]"/>`);
