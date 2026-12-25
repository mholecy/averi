import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installVirtualClock } from '../../scripts/differential/clock.js';
import { loadCorpus, type Recording } from '../../scripts/differential/corpus.js';
import { connect } from '../../scripts/differential/differential.js';
import { installFakeDevice } from '../../scripts/differential/fake-device.js';
import { cellOf, recordedProfile } from '../../scripts/differential/golden.js';
import { loadSide, type Side } from '../../scripts/differential/side.js';
import { configOf, PREFLIGHT, scenariosFor, toolArgs, type Scenario, type Target } from '../../scripts/perf/scenarios.js';
import { allPassed } from '../../scripts/truth/replies.js';
import type { CellTruth, LabApp } from '../../scripts/truth/schema.js';

// Every scenario of the baseline whose cell has a committed capture, called on that capture through the fake device
// with the arguments and the averi.yaml the baseline uses. The screen is still: a tap, an assert, a launch and a stop
// with no swipe claim what they will on a device; a fill and a scroll cannot, and must get as far as a still screen
// lets them — the field found, focused and typed into, the row found and stroked toward. A selector that stops matching
// says "waiting for element … to appear" or "never appeared in the tree" instead, and fails here.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TYPED = /the typing did not reach it, or the field refused it/;
const STROKED = /failed after [1-9]\d* swipes? — element is in the viewport but (?:CLIPPED at bottom|its bottom \d+ pt)/;

const NOT_IN_FRONT = /Launched dev\.averi\.lab on ios\n⚠ 3 s after launching dev\.averi\.lab/;

/** How a still screen ends a scenario that cannot claim on one. */
const STILL: Record<string, RegExp> = {
  fill: TYPED,
  'fill-20': TYPED,
  'fill-clear-text': TYPED,
  'fill-kbd-up': TYPED,
  'fill-kbd-covered': TYPED,
  'verify-flow': TYPED,
  'rn-fill': TYPED,
  'rn-fill-20': TYPED,
  'scroll-fully': STROKED,
  // The fake recognizer reads no text, in the region it is given all the same.
  ocr: /the recognizer read no text in this element rect/,
};
/**
 * What a capture's source changes in that: under WebDriverAgent the still keyboard never leaves, so the configured title
 * is tapped, averi's own drag follows, and the fill is refused; and its
 * app in front is the replay's own, never the one launched, so a launch says it was not seen there.
 */
const STILL_BY_SOURCE: Partial<Record<Recording['source'], Record<string, RegExp>>> = {
  wda: {
    launch: NOT_IN_FRONT,
    'fill-kbd-covered': /Tapped text:"Transfer details" at .* to hide the soft keyboard covering id:"lab\.form-keyboard\.vs", but it is still up/,
  },
};
/**
 * Scenarios no capture can replay: the keypad has none, a cold ensure_state needs the catalog's screen, and the picker's
 * last row is in no tree until the list has been scrolled.
 */
const NOT_REPLAYED = ['ensure-cold', 'scroll', 'pin-keypad', 'pin-keypad-twice'];
/** The screen a scenario with no cell of its own is asked on. */
const SCREEN: Record<string, string> = { launch: 'open', 'ensure-warm': 'open' };

const cellFor = (s: Scenario) => (typeof s.setup === 'object' && 'cell' in s.setup ? s.setup.cell : SCREEN[s.id]);
const appOfRun = (run: string): LabApp => (/^(?:android|ios)-rn-/.test(run) ? 'react-native' : 'native');

let side: Side;
let corpus: Recording[];
let dir: string;
beforeAll(async () => {
  installFakeDevice();
  installVirtualClock();
  side = await loadSide(ROOT);
  corpus = (await loadCorpus(join(ROOT, 'tests/fixtures/truth'))).filter((r) => r.truth !== undefined && r.screenshot !== undefined);
  dir = await mkdtemp(join(tmpdir(), 'averi-perf-scenarios-'));
}, 60_000);
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const capturesOf = (target: Target, cell: string) =>
  corpus.filter((r) => r.platform === target.platform && appOfRun(r.run) === target.app && cellOf(r) === cell && (r.source === 'uiautomator' || r.source === target.treeSource));

async function replay(r: Recording, target: Target, tool: string, args: Record<string, unknown>): Promise<string> {
  const configPath = join(dir, 'averi.yaml');
  await writeFile(configPath, JSON.stringify(configOf(target, scenariosFor(target))));
  const truth = JSON.parse(await readFile(r.truth!, 'utf8')) as CellTruth;
  const c = await connect(side, r, await recordedProfile(r, truth, await readFile(r.screenshot!)));
  try {
    return (await c.call({ tool: tool as never, args: toolArgs(target.platform, configPath, tool, args) }, configPath)).reply;
  } finally {
    await c.close();
  }
}

const TARGETS: Target[] = (['native', 'react-native'] as const).flatMap((app) => [
  { platform: 'android' as const, app, treeSource: 'auto' as const },
  { platform: 'ios' as const, app, treeSource: 'idb' as const },
  { platform: 'ios' as const, app, treeSource: 'wda' as const },
]);

describe.each(TARGETS)('the baseline on $platform, $app, $treeSource', (target) => {
  // idb's reads of the React Native cells list no id of a field: its fills are measured to fail there.
  const unlisted = target.treeSource === 'idb' && target.app === 'react-native' ? ['rn-fill', 'rn-fill-20'] : [];
  const scenarios = scenariosFor(target).filter((s) => !NOT_REPLAYED.includes(s.id) && !unlisted.includes(s.id));

  it.each(scenarios.map((s) => [s.id, s] as const))('%s', async (id, s) => {
    const captures = capturesOf(target, cellFor(s));
    expect(captures.length).toBeGreaterThan(0);
    for (const r of captures) {
      const reply = await replay(r, target, s.tool, s.args);
      const still = STILL_BY_SOURCE[r.source]?.[id] ?? STILL[id];
      if (still === undefined) expect([r.id, s.ok(reply), reply]).toEqual([r.id, true, reply]);
      else expect(`${r.id}: ${reply}`).toMatch(still);
    }
  }, 60_000);
});

describe('the preflight of `auto`', () => {
  it.each(['native', 'react-native'] as const)('%s: its assert passes on the captured cell through WebDriverAgent', async (app) => {
    const target: Target = { platform: 'ios', app, treeSource: 'wda' };
    const [capture] = capturesOf(target, PREFLIGHT[app].cell);
    expect(allPassed(await replay(capture, target, 'assert', PREFLIGHT[app].args))).toBe(true);
  }, 60_000);
});
