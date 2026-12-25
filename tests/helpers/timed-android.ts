import { vi } from 'vitest';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { AFTER_ACTION_MS, type AndroidReader } from '../../src/adapters/android-reader.js';
import type { ExecFn } from '../../src/adapters/exec.js';
import type { Rect } from '../../src/adapters/types.js';
import { drawnOverStrip } from './android-dumps.js';

/** A node of the screen: a button unless it says otherwise. */
export interface Shown {
  id: string;
  rect: Rect;
  text?: string;
  input?: true;
}

/** `shown` as uiautomator lists it, over a 1080x2220 screen. */
const xmlOf = (shown: readonly Shown[]): string => {
  const at = ({ x, y, width, height }: Rect) => `[${x},${y}][${x + width},${y + height}]`;
  const attrs = 'package="a.b" checkable="false" checked="false" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false"';
  const nodes = shown.map((n, i) => `<node index="${i}" text="${n.text ?? ''}" resource-id="${n.id}" class="${n.input ? 'android.widget.EditText' : 'android.widget.Button'}" content-desc="" clickable="true" ${attrs} bounds="${at(n.rect)}" />`);
  return `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" ${attrs} bounds="[0,0][1080,2220]">${nodes.join('')}</node></hierarchy>`;
};

/**
 * The real Android adapter over a device in virtual time (tests/helpers/virtual-time.ts), its trees by the reader, by
 * dumps, or by the reader after a first dump: dumps of 2 s: 0.7 s to start, a second without an event, a snapshot, 0.3 s to end. `screen` says what is shown and
 * when that last raised an event; `did` is told each input command, sent in no time.
 */
export function timedAndroid(by: 'reader' | 'dump' | 'dump, then reader', screen: (now: number) => { shown: readonly Shown[]; event: number }, did: (command: string, now: number) => void = () => {}) {
  const now = () => performance.now();
  const spend = (ms: number) => void vi.advanceTimersByTime(ms);
  let acted = -Infinity;
  let up = false;
  const snapshots: number[] = [];
  const snapshot = (quietFrom: () => number): string => {
    while (now() < quietFrom() + 1_000) spend(10);
    snapshots.push(now());
    return xmlOf(screen(now()).shown);
  };
  const exec: ExecFn = async (_cmd, args) => {
    const command = args.slice(2).join(' ');
    let out = '';
    if (command.includes('uiautomator dump')) {
      spend(700);
      const from = now();
      out = snapshot(() => Math.max(from, screen(now()).event));
      spend(300);
    } else if (command.includes('wm size')) out = 'Physical size: 1080x2220';
    else if (/^shell (input|am|monkey|pm)/.test(command)) did(command, now());
    return { stdout: Buffer.from(out), stderr: '' };
  };
  const reader = {
    tree: async (dump: () => Promise<string>) => {
      if (by === 'dump, then reader' && !up) return (up = true), { said: await dump(), byReader: false };
      return { said: snapshot(() => Math.max(acted + AFTER_ACTION_MS, screen(now()).event)), byReader: true };
    },
    acting: async <T>(run: () => Promise<T>) => {
      try {
        return await run();
      } finally {
        acted = now();
      }
    },
    dispose: async () => {},
  } as unknown as AndroidReader;
  const adapter = new AndroidAdapter({ serial: 'S', exec, drawnOverStrip, ...(by !== 'dump' && { reader }) });
  return { adapter, snapshots };
}
