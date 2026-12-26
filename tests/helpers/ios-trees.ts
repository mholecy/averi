import { readdir, readFile } from 'node:fs/promises';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { wdaSourceRoot } from './wda-source-root.js';

export async function iosTrees(): Promise<[string, UiNode][]> {
  const trees: [string, UiNode][] = [];
  const skipped: string[] = [];
  const dirs = [new URL('../fixtures/', import.meta.url), new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url), new URL('../fixtures/truth/ios-rn-iphone17-ios27/', import.meta.url)];
  for (const dir of dirs) {
    // averi's own snapshots, not a source's tree.
    for (const file of (await readdir(dir)).filter((f) => f.endsWith('.json') && !f.includes('-ui-snapshot-'))) {
      const text = await readFile(new URL(file, dir), 'utf8');
      if (file.startsWith('idb-') || file.endsWith('.idb.json')) {
        const json = JSON.parse(text) as unknown;
        const shaped = json as { screens?: Record<string, unknown[]>; positions?: Record<string, unknown[]>; elements?: unknown[] };
        const lists = Array.isArray(json) ? [json] : [...Object.values(shaped.screens ?? shaped.positions ?? {}), ...(shaped.elements ? [shaped.elements] : [])];
        if (lists.length === 0) throw new Error(`${file}: an idb fixture of no known shape`);
        lists.forEach((list, i) => trees.push([`${file}#${i}`, parseIdbDescribeAll(JSON.stringify(list))]));
      } else if (file.startsWith('wda-') || file.endsWith('.wda.json')) {
        if (wdaSourceRoot(JSON.parse(text) as { type?: unknown; value?: unknown }) === undefined) skipped.push(file);
        else trees.push([file, parseWdaSource(text)]);
      }
    }
  }
  // Exactly these are skipped, so a tree that stops parsing fails every sweep.
  if (JSON.stringify(skipped.sort()) !== JSON.stringify([...NOT_TREES].sort())) {
    throw new Error(`the WDA fixtures that hold no tree are ${JSON.stringify(skipped)}, not ${JSON.stringify(NOT_TREES)}`);
  }
  return trees;
}

const NOT_TREES: readonly string[] = [
  'wda-activeappinfo-lab-b4.json',
  'wda-activeappinfo-lab-session-a216.json',
  'wda-activeappinfo-mobilesafari-b4.json',
  'wda-activeappinfo-springboard-b5.json',
  'wda-keys-404-invalid-session-b10.json',
  'wda-keys-gate-b10-g2.json',
  'wda-status-session-a216.json',
];
