import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { completeness, incompleteLine, runFiles, runsIn, selectorOf, writeCases, type Asked } from '../../../scripts/truth/batch/cases.js';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { askedOf, DEV_CASES } from '../../../scripts/truth/batch/lab-run.js';
import { liveTableOf } from '../../../scripts/truth/batch/live-table.js';
import { summarize, THIS_CHECKOUT } from '../../../scripts/truth/live-cases.js';

// Loads the real live-cases.ts, a heavy import every mutant would pay for: keep it out of cases.test.ts.

const ROOT = join(import.meta.dirname, '..', '..', '..');
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'batch-cases-live-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('selectorOf over the real live-cases table', () => {
  const select = selectorOf(liveTableOf(ROOT));

  it('kf1–kf3 on Android, p7w, p7, b1d and b7 on iOS: each there', async () => {
    expect(await select({ platform: 'android', app: 'native', sources: ['uiautomator'], cases: ['kf1', 'kf2', 'kf3'] }, 'uiautomator')).toEqual(['kf1', 'kf2', 'kf3']);
    const ios = { platform: 'ios', app: 'native', sources: ['wda', 'idb'], cases: ['p7w', 'p7', 'b1d', 'b7'] } as const;
    expect([...(await select(ios, 'wda')), ...(await select(ios, 'idb'))]).toEqual(expect.arrayContaining(['p7w', 'p7', 'b1d', 'b7']));
  });

  it('every case of the react-native-dev block is there', async () => {
    const selected = await select(askedOf('react-native-dev'), 'uiautomator');
    expect([...selected].sort()).toEqual([...DEV_CASES].sort());
  });

  it('an id the table lacks, and one it holds for the other platform only (p7w is iOS\'s): neither selected', async () => {
    expect(await select({ platform: 'android', app: 'native', sources: ['uiautomator'], cases: ['kf1', 'no-such-case', 'p7w'] }, 'uiautomator')).toEqual(['kf1']);
  });
});

describe('completeness over the real selector and summarize\'s own header', () => {
  const KF: Asked = { platform: 'android', app: 'native', sources: ['uiautomator'], cases: ['kf1', 'kf2', 'kf3'] };
  const summary = (ids: string[]) => {
    const header = summarize({ platform: 'android', sources: [], results: [], side: THIS_CHECKOUT }).lines.slice(0, 2);
    return [...header, '', '## uiautomator', ...ids.map((id) => `- ok ${id} form-keyboard-floating: says — why`), ''].join('\n');
  };
  const put = (name: string, ids: string[]) => {
    writeCases(nodeFs, dir, name, KF);
    const f = runFiles(dir, name);
    writeFileSync(f.record, '{"platform":"android","side":"this checkout","results":[]}');
    writeFileSync(f.log, summary(ids));
    writeFileSync(f.summary, summary(ids));
  };

  it('kf1–kf3 all in the summary: complete; kf3 missing: named; a .cases that never ran: INCONCLUSIVE in the block\'s line (batch-9: never an invisible gap)', async () => {
    const select = selectorOf(liveTableOf(ROOT));
    put('android-kf-1', ['kf1', 'kf2', 'kf3']);
    put('android-kf-2', ['kf1', 'kf2']);
    writeCases(nodeFs, dir, 'android-kf-3', KF);
    const runs = await Promise.all(runsIn(nodeFs, dir).map(async (name) => ({ name, result: await completeness({ dir, name, select }) })));
    expect(runs.map((r) => [r.name, r.result.ok])).toEqual([
      ['android-kf-1', true],
      ['android-kf-2', false],
      ['android-kf-3', false],
    ]);
    expect(incompleteLine('kf live verdict', runs)).toBe(
      'kf live verdict: INCONCLUSIVE — 2 of 3 run(s) incomplete: android-kf-2 — uiautomator: kf3 missing from the summary | android-kf-3 — asked but never ran (no record, log or summary beside its .cases)',
    );
  });

  it('a table that does not load (no live-cases.ts at that checkout): named, never thrown', async () => {
    put('android-kf-1', ['kf1', 'kf2', 'kf3']);
    const r = await completeness({ dir, name: 'android-kf-1', select: selectorOf(liveTableOf(dir)) });
    expect(r.ok === false && r.why).toMatch(/main's live cases could not be read: /);
  });

  it('no case asked: every forms case main runs on Android under uiautomator must be there (the default group, forms)', async () => {
    const select = selectorOf(liveTableOf(ROOT));
    const all = await select({ ...KF, cases: [] }, 'uiautomator');
    expect(all).toEqual(expect.arrayContaining(['kf1', 'kf2', 'kf3', 'p7']));
    expect(all).not.toContain('p7w');
  });
});
