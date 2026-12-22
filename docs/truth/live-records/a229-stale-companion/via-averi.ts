// A229's averi arm (run.sh): one step through IosAdapter, the adapter averi's tools drive, in a process of its own.
//   node --import tsx docs/truth/live-records/a229-stale-companion/via-averi.ts <udid> tap <x> <y>
//   … <udid> find <label>   the centre of the first node so labelled, `x y`; `none` when the tree has none
// The helper is ready before the step (AVERI_IDB_HELPER=off: none, the CLI serves). It is warmed with `idb --help`,
// which reaches no companion, so the step itself is the first call to meet the registry. Exit 1: the step failed, its
// error on stdout as an agent reads it.
import { exec } from '../../../../src/adapters/exec.js';
import { IDB_HELPER_CALL_START } from '../../../../src/adapters/idb.js';
import { IdbHelper, idbHelperDisabled } from '../../../../src/adapters/idb-helper.js';
import { IosAdapter } from '../../../../src/adapters/ios.js';
import { createIosTreeSource } from '../../../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../../../src/adapters/types.js';

const [udid, verb, a, b] = process.argv.slice(2);
if (udid === undefined || a === undefined || (verb !== 'tap' && verb !== 'find')) throw new Error('usage: via-averi.ts <udid> tap <x> <y> | find <label>');

const idbHelper = new IdbHelper();
if (!idbHelperDisabled()) {
  const until = Date.now() + 15_000;
  while (idbHelper.run(['--help'], { timeoutMs: 5_000 }) === undefined) {
    if (Date.now() > until) throw new Error('the idb helper never said ready');
    await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => setTimeout(r, 500)); // its answer: the helper is idle again
}
let served = 0;
IDB_HELPER_CALL_START.subscribe(() => void served++);

const adapter = new IosAdapter({ udid, exec, treeSource: createIosTreeSource('idb', udid, { exec, idbHelper }), idbHelper });
const labelled = (node: UiNode): UiNode | undefined =>
  node.label === a ? node : node.children.reduce<UiNode | undefined>((hit, child) => hit ?? labelled(child), undefined);
try {
  if (verb === 'tap') {
    await adapter.tap(Number(a), Number(b));
    console.log(`tapped via ${served > 0 ? 'helper' : 'cli'}`);
  } else {
    const rect = labelled(await adapter.uiTree())?.rect;
    console.log(rect === undefined ? 'none' : `${Math.round(rect.x + rect.width / 2)} ${Math.round(rect.y + rect.height / 2)}`);
  }
} catch (e) {
  console.log(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await adapter.dispose();
}
