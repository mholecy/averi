import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { type Case, judged, rejudge as rejudgeRecord, rejudgedResults, ROOT, type RunRecord, selectCases, summarizeRecord, THIS_CHECKOUT } from '../../scripts/truth/live-cases.js';
import type { LiveVerdict } from '../../scripts/truth/live-visibility.js';
import { failuresJson, failuresOf } from '../../scripts/truth/rejudge-failures.js';
import { hedgedLead } from '../../scripts/truth/replies.js';
import type { LabState } from '../../scripts/truth/schema.js';
import { readLiveRecord, type LiveRecord, type RecordedCase, withFieldValue } from '../helpers/live-records.js';

const run = promisify(execFile);
/** Fixed since and struck off live-known.ts: older records read it not known. */
const A38B_IDB = ['scroll:carousel-in-list.C'];

const pathOf = (record: string) => (record.startsWith('/') ? record : `docs/truth/live-records/${record}`);

async function rejudgeInProcess(record: string, groups: string): Promise<{ code: number; out: string }> {
  const file = pathOf(record);
  const recorded = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8')) as RunRecord;
  const { lines, exitCode } = await rejudgeRecord(recorded, file, { groups: groups.split(',') });
  return { code: exitCode, out: `${lines.join('\n')}\n` };
}

const rejudgeCli = (record: string, groups: string) => rejudgeCliWith(record, groups, []);
const rejudgeCliWith = (record: string, groups: string, more: readonly string[]) => rejudgeCliArgs(['--rejudge', pathOf(record), '--groups', groups, ...more]);
async function rejudgeCliArgs(args: readonly string[]): Promise<{ code: number; out: string }> {
  try {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', 'scripts/truth/live.ts', ...args], { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 });
    return { code: 0, out: stdout };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? -1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

describe('live.ts --rejudge, the CLI: argv in, the summary on stdout, the exit code', () => {
  it.each([
    ['ios-wda-long-list-parked-2.json', 'visibility', 0],
    ['ios-forms-r8-l2-before.json', 'forms', 1],
  ] as const)('%s (--groups %s): exit %i, printing exactly what rejudge() returns', { timeout: 60_000 }, async (record, groups, code) => {
    const cli = await rejudgeCli(record, groups);
    expect(cli).toEqual(await rejudgeInProcess(record, groups));
    expect(cli.code).toBe(code);
    expect(cli.out.split('\n')[0]).toMatch(/^<!-- averi: .+ \(rejudged from docs\/truth\/live-records\/.+\.json\) -->$/);
    expect(cli.out).toContain(`(rejudged from docs/truth/live-records/${record})`);
  });
});

describe('live.ts --rejudge --failures <file>: the summary\'s failure reasons as data beside it (A21, rejudge-failures.ts#failuresJson)', () => {
  it.each([
    ['ios-wda-long-list-parked-2.json', 'visibility'],
    ['ios-forms-r8-l2-before.json', 'forms'],
  ] as const)('%s (--groups %s): the reasons rejudge() returns, written as JSON; one a reason exactly when the exit is 1', { timeout: 60_000 }, async (record, groups) => {
    const dir = await mkdtemp(join(tmpdir(), 'live-failures-'));
    try {
      const file = join(dir, 'r.rejudge.json');
      const cli = await rejudgeCliWith(record, groups, ['--failures', file]);
      const recorded = JSON.parse(readFileSync(resolve(ROOT, pathOf(record)), 'utf8')) as RunRecord;
      const own = await rejudgeRecord(recorded, pathOf(record), { groups: groups.split(',') });
      expect(readFileSync(file, 'utf8')).toBe(failuresJson(own.failures));
      expect(failuresOf(readFileSync(file, 'utf8'))!.length > 0).toBe(cli.code === 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refused without --rejudge: only a rejudge writes its reasons', { timeout: 60_000 }, async () => {
    const cli = await rejudgeCliArgs(['--serial', 'x', '--failures', '/nonexistent/f.json']);
    expect(cli.code).not.toBe(0);
    expect(cli.out).toContain('--failures: only a rejudge writes its failure reasons; pass --rejudge <record>');
  });
});

describe('judged — the first read, and the late one 3 s after it', () => {
  const read = (focus: string): LabState => ({ cell: 'form-basic', ready: true, screen: { x: 0, y: 0, width: 402, height: 874 }, scale: 3, frames: {}, events: [], focus });
  const VERDICTS: Record<string, LiveVerdict> = {
    name: { outcome: 'ok', why: 'the focus on name' },
    phone: { outcome: 'LOUD', why: 'the focus on phone', cls: 'loud-untouched', kind: 'refused' },
    note: { outcome: 'LOUD', why: 'the focus on note', cls: 'loud-changed', kind: 'other' },
    email: { outcome: 'MISMATCH', why: 'the focus on email', cls: 'tap-claim', kind: 'Tapped' },
  };
  const c: Case = { id: 'x1', group: 'forms', cell: 'form-basic', says: 'a synthesized case', calls: [], judge: (s) => VERDICTS[s.focus!] };
  const judge = (state: string, late?: string) => judged(c, { source: 'idb', replies: [], launched: read('name'), after: [], state: read(state), late: late === undefined ? undefined : read(late) });

  it('a recorded late read is judged whatever the case declares now: a record is what was read then', () => {
    const declared: Case = { ...c, reads: { late: false } };
    expect(judged(declared, { source: 'idb', replies: [], launched: read('name'), after: [], state: read('phone'), late: read('name') }).outcome).toBe('ok');
  });

  it('no late read: the first verdict', () => {
    expect(judge('phone')).toEqual(VERDICTS.phone);
  });

  it('an ok first read is never read again, whatever the late one says', () => {
    expect(judge('name', 'email')).toEqual(VERDICTS.name);
  });

  it('a late read with the same outcome: the first verdict kept whole — its why, rule and kind, not the late one\'s', () => {
    expect(judge('phone', 'note')).toEqual(VERDICTS.phone);
  });

  it('a late read with another outcome: the late verdict, its why saying so and quoting the first', () => {
    expect(judge('email', 'name')).toEqual({ outcome: 'ok', why: 'the focus on name (only 3 s later; first read: the focus on email)' });
    expect(judge('email', 'phone')).toEqual({ ...VERDICTS.phone, why: 'the focus on phone (only 3 s later; first read: the focus on email)' });
  });
});

/** Records from before averi refused these values up front (docs/adr/0037): `input text` had typed a prefix. */
const PRE_D43A_LOUD = /^- LOUD \(loud-changed\) (b1d|b7) .*\[NOT known: loud-changed on refused, where KNOWN pins loud-untouched on refused \(bug:2026-10-16-lab-android-type-text-types-a-prefix-then-fails-on-non-ascii\.md\)\]$/gm;

/**
 * Records from before averi typed these values through `/wda/keys` (docs/adr/0037), so live-known.ts no longer files
 * them.
 */
const PRE_D43_WDA_LOUD = /^- LOUD \(loud-untouched\) (b1d|b7) (?!.*\[known).*$/gm;

/** Records from before the dump parser kept a trailing space: g2 reads ok there, which the ratchet calls FIXED. */
const PRE_D72_G2 = /^(Known but ok this run|FIXED, not intermittent — strike off live-known\.ts): uiautomator g2$/gm;

describe('live.ts --rejudge over the committed visibility records', () => {
  it.each([
    ['ios-wda-long-list-parked-2.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-wda-long-list-parked-3.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-forms-r7-lab-1.json', 'forms', { cases: 46, ok: 38, loud: 8, mismatches: 0, preD43Wda: true }],
    ['ios-forms-r7-lab-2.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-forms-r7-lab-3.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-forms-r7-lab-4.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-forms-r7-lab-5.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-forms-r7-lab-picker.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['android-vis-sheet-dialog-run1.json', 'visibility', { cases: 13, ok: 13, loud: 0, mismatches: 0 }],
    ['android-vis-sheet-dialog-run2.json', 'visibility', { cases: 13, ok: 13, loud: 0, mismatches: 0 }],
    ['android-vis-sheet-dialog-run3.json', 'visibility', { cases: 13, ok: 13, loud: 0, mismatches: 0 }],
    ['android-hint-everywhere-9fa59ae-c2c4.json', 'forms', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-hint-everywhere-e726c77-c2c4.json', 'forms', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-hint-c5c7-r7cr.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-rn-field-055c666.json', 'forms,visibility', { cases: 18, ok: 13, loud: 5, mismatches: 0 }],
    ['ios-rn-field-97de1b9.json', 'forms,visibility', { cases: 18, ok: 11, loud: 7, mismatches: 0 }],
    ['ios-wda-stop-carousel-r23-1.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-wda-stop-carousel-r23-2.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-wda-stop-carousel-r23-3.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-wda-stop-carousel-r23-4.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-wda-forms-r23-ios-stop.json', 'forms', { cases: 23, ok: 18, loud: 5, mismatches: 0, preD43Wda: true }],
    ['ios-wda-forms-r23.json', 'forms', { cases: 23, ok: 18, loud: 5, mismatches: 0, preD43Wda: true }],
    ['ios-wda-cut-cells-r23-ios-stop.json', 'visibility', { cases: 16, ok: 16, loud: 0, mismatches: 0 }],
    ['ios-wda-cut-cells-r23.json', 'visibility', { cases: 16, ok: 16, loud: 0, mismatches: 0 }],
    ['ios-keyboard-fallbacks-k-run1.json', 'forms', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-keyboard-fallbacks-k-run2.json', 'forms', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-keyboard-fallbacks-k-run3.json', 'forms', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-keyboard-fallbacks-dismissal.json', 'dismissal', { cases: 24, ok: 24, loud: 0, mismatches: 0 }],
    ['cal7-d928789-1.json', 'dismissal', { cases: 8, ok: 3, loud: 5, mismatches: 0 }],
    ['ios-rn-forms-a9-1.json', 'forms', { cases: 12, ok: 11, loud: 1, mismatches: 0 }],
    ['ios-rn-forms-a9-2.json', 'forms', { cases: 12, ok: 11, loud: 1, mismatches: 0 }],
    ['ios-rn-forms-a9-3.json', 'forms', { cases: 12, ok: 11, loud: 1, mismatches: 0 }],
    ['ios-rn-forms-a9-4.json', 'forms', { cases: 12, ok: 10, loud: 2, mismatches: 0 }],
    ['ios-rn-forms-a9-5.json', 'forms', { cases: 12, ok: 11, loud: 1, mismatches: 0 }],
    ['ios-forms-a9.json', 'forms', { cases: 46, ok: 38, loud: 8, mismatches: 0, preD43Wda: true }],
    ['android-k7-eyes-1.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-k7-eyes-2.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-k7-eyes-3.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-k7-eyes-r1.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-forms-eyes.json', 'forms', { cases: 25, ok: 23, loud: 2, mismatches: 0, preD43a: true }],
    ['ios-wda-dismissal-r7final.json', 'dismissal', { cases: 12, ok: 12, loud: 0, mismatches: 0 }],
    ['ios-idb-dismissal-r7final.json', 'dismissal', { cases: 12, ok: 12, loud: 0, mismatches: 0 }],
    ['ios-wda-forms-r7final.json', 'forms', { cases: 23, ok: 20, loud: 3, mismatches: 0, preD43Wda: true }],
    ['ios-rn-wda-r7final-1.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['ios-rn-wda-r7final-2.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['ios-rn-wda-r7final-3.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['ios-rn-idb-r7final.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['ios-wda-long-list-r7final-1.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-wda-long-list-r7final-2.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-wda-long-list-r7final-3.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['android-forms-r7final.json', 'forms', { cases: 25, ok: 23, loud: 2, mismatches: 0, preD43a: true }],
    ['android-rn-r7final-1.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['android-rn-r7final-2.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['android-rn-r7final-3.json', 'forms,visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['ios-forms-r8-l2-1.json', 'forms', { cases: 4, ok: 3, loud: 1, mismatches: 0 }],
    ['ios-forms-r8-l2-2.json', 'forms', { cases: 4, ok: 4, loud: 0, mismatches: 0 }],
    ['ios-forms-r8-l2-3.json', 'forms', { cases: 4, ok: 4, loud: 0, mismatches: 0 }],
    ['android-vis-r14-le1.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-vis-r16-le2-1.json', 'visibility', { cases: 4, ok: 2, loud: 0, mismatches: 2 }],
    ['ios-vis-r14-le3-1.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-le3-2.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['android-vis-r14-va1.json', 'visibility', { cases: 5, ok: 5, loud: 0, mismatches: 0 }],
    ['android-vis-r14-va1-2.json', 'visibility', { cases: 5, ok: 5, loud: 0, mismatches: 0 }],
    ['android-vis-r14-lv1-2.json', 'visibility', { cases: 18, ok: 15, loud: 3, mismatches: 0 }],
    ['android-vis-r14-lv1-3.json', 'visibility', { cases: 18, ok: 15, loud: 3, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-R-1.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-R-2.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-R-3.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-R-4.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-R-5.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-L-1.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-L-2.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-dense-L-3.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-floating-R-1.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-floating-R-2.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r14-lv3-floating-R-3.json', 'visibility', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['ios-vis-r16-blur-1.json', 'visibility', { cases: 30, ok: 30, loud: 0, mismatches: 0 }],
    ['ios-vis-r16-blur-2.json', 'visibility', { cases: 30, ok: 30, loud: 0, mismatches: 0 }],
    ['ios-idb-sheet-r16-r6-1.json', 'visibility', { cases: 2, ok: 0, loud: 0, mismatches: 2 }],
    ['ios-idb-sheet-r16-r6-2.json', 'visibility', { cases: 2, ok: 0, loud: 0, mismatches: 2 }],
    ['ios-idb-sheet-r16-r6-3.json', 'visibility', { cases: 2, ok: 0, loud: 0, mismatches: 2 }],
    ['ios-vis-r1023-ni1-1.json', 'visibility', { cases: 8, ok: 5, loud: 3, mismatches: 0 }],
    ['ios-vis-r1023-ni1-wda-1.json', 'visibility', { cases: 9, ok: 9, loud: 0, mismatches: 0 }],
    ['android-forms-r1023-phone-1.json', 'forms', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['android-forms-r1023-phone-2.json', 'forms', { cases: 29, ok: 27, loud: 2, mismatches: 0, preD43a: true }],
    ['android-forms-r1023-phone-3.json', 'forms', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-1.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-2.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-3.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-4.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-5.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-6.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-vis-r1023-lv2-7.json', 'visibility', { cases: 7, ok: 7, loud: 0, mismatches: 0 }],
    ['android-forms-r1023b-fu1-cr-1.json', 'forms', { cases: 3, ok: 0, loud: 0, mismatches: 0, skipped: 3 }],
    ['android-forms-r1023b-fu1-cr-2.json', 'forms', { cases: 3, ok: 0, loud: 0, mismatches: 0, skipped: 3 }],
    ['android-forms-r1023b-fu1-cr-3.json', 'forms', { cases: 3, ok: 0, loud: 0, mismatches: 0, skipped: 3 }],
    ['android-vis-r1023b-r19-1.json', 'visibility', { cases: 39, ok: 39, loud: 0, mismatches: 0 }],
    ['android-vis-r1023b-r19-2.json', 'visibility', { cases: 39, ok: 39, loud: 0, mismatches: 0 }],
    ['android-vis-r1023b-r19-3.json', 'visibility', { cases: 39, ok: 39, loud: 0, mismatches: 0 }],
    ['android-forms-r1023b-r19-1.json', 'forms', { cases: 32, ok: 27, loud: 2, mismatches: 0, skipped: 3, preD43a: true }],
    ['android-forms-r1023b-r19-2.json', 'forms', { cases: 32, ok: 27, loud: 2, mismatches: 0, skipped: 3, preD43a: true }],
    ['android-forms-r1023b-r19-3.json', 'forms', { cases: 32, ok: 27, loud: 2, mismatches: 0, skipped: 3, preD43a: true }],
    ['android-vis-r1023b-r19-cr-1.json', 'visibility', { cases: 39, ok: 39, loud: 0, mismatches: 0 }],
    ['android-forms-r1023b-r19-cr-1.json', 'forms', { cases: 32, ok: 27, loud: 2, mismatches: 0, skipped: 3, preD43a: true }],
    ['android-vis-r1023b-r19-cr-2.json', 'visibility', { cases: 39, ok: 39, loud: 0, mismatches: 0 }],
    ['android-forms-r1023b-r19-cr-2.json', 'forms', { cases: 32, ok: 27, loud: 2, mismatches: 0, skipped: 3, preD43a: true }],
    ['android-forms-r1023b-row19-1.json', 'forms', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-vis-r9-absent-1.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-vis-r9-absent-2.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-vis-r9-absent-3.json', 'visibility', { cases: 2, ok: 2, loud: 0, mismatches: 0 }],
    ['ios-rn-banner-lr3-1.json', 'visibility', { cases: 6, ok: 3, loud: 0, mismatches: 3 }],
    ['ios-rn-banner-lr3-2.json', 'visibility', { cases: 6, ok: 3, loud: 0, mismatches: 3 }],
    ['ios-rn-field-lr3.json', 'visibility', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-rn-forms-lr3.json', 'forms', { cases: 12, ok: 12, loud: 0, mismatches: 0 }],
    ['ios-rn-vis-lr3-3.json', 'visibility', { cases: 12, ok: 9, loud: 0, mismatches: 3 }],
    ['ios-rn-forms-lr3-2.json', 'forms', { cases: 12, ok: 12, loud: 0, mismatches: 0 }],
    ['ios-forms-d40-1.json', 'forms', { cases: 68, ok: 62, loud: 6, mismatches: 0, preD43Wda: true }],
    ['ios-rn-forms-d40-1.json', 'forms', { cases: 10, ok: 8, loud: 2, mismatches: 0 }],
    ['android-forms-d40-1.json', 'forms', { cases: 42, ok: 37, loud: 2, mismatches: 0, skipped: 3, preD43a: true }],
    ['ios-idb-forms-d43a-1.json', 'forms', { cases: 7, ok: 5, loud: 2, mismatches: 0 }],
    ['ios-wda-forms-d43a-1.json', 'forms', { cases: 7, ok: 5, loud: 2, mismatches: 0, preD43Wda: true }],
    ['android-forms-d43a-1.json', 'forms', { cases: 7, ok: 5, loud: 2, mismatches: 0 }],
    ['ios-wda-ensure-d30-1.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-ensure-d30-1.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-idb-ensure-d50-1.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-idb-forms-d51-1.json', 'forms', { cases: 4, ok: 4, loud: 0, mismatches: 0 }],
    ['ios-wda-forms-d51-1.json', 'forms', { cases: 4, ok: 4, loud: 0, mismatches: 0 }],
    ['android-forms-d51-1.json', 'forms', { cases: 4, ok: 4, loud: 0, mismatches: 0 }],
    ['android-forms-d37-uptime-1.json', 'forms', { cases: 10, ok: 10, loud: 0, mismatches: 0 }],
    ['android-forms-l7-1.json', 'forms', { cases: 19, ok: 19, loud: 0, mismatches: 0, preD72: true }],
    ['ios-wda-forms-l7-1.json', 'forms', { cases: 18, ok: 17, loud: 0, mismatches: 1 }],
    ['ios-rn-idb-forms-l7-1.json', 'forms', { cases: 8, ok: 6, loud: 1, mismatches: 1 }],
    ['ios-rn-idb-forms-l7-2.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-idb-forms-l7-3.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-idb-forms-l7-4.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-idb-forms-l7-5.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-wda-forms-l7-1.json', 'forms', { cases: 8, ok: 7, loud: 0, mismatches: 1 }],
    ['ios-rn-wda-forms-l7-2.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-wda-forms-l7-3.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-wda-forms-l7-4.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['ios-rn-wda-forms-l7-5.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['android-ensure-d30-2.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-ensure-d30-3.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-idb-ensure-d30-2.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-idb-ensure-d30-3.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-wda-ensure-d30-2.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['ios-wda-ensure-d30-3.json', 'ensure', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-forms-d61-1.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['android-forms-d61-2.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-idb-forms-d61-1.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-idb-forms-d61-2.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-wda-forms-d61-1.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['ios-wda-forms-d61-2.json', 'forms', { cases: 6, ok: 6, loud: 0, mismatches: 0 }],
    ['android-forms-d61-whole.json', 'forms', { cases: 54, ok: 49, loud: 2, mismatches: 0, skipped: 3, preD72: true }],
    ['ios-idb-forms-d61-whole.json', 'forms', { cases: 46, ok: 42, loud: 3, mismatches: 1 }],
    ['ios-wda-forms-d61-whole.json', 'forms', { cases: 46, ok: 42, loud: 3, mismatches: 1, preD43Wda: true }],
    ['android-carousel-t7a-1.json', 'carousel', { cases: 8, ok: 8, loud: 0, mismatches: 0 }],
    ['android-carousel-t7a-2.json', 'carousel', { cases: 8, ok: 8, loud: 0, mismatches: 0 }],
    ['android-carousel-t7a-3.json', 'carousel', { cases: 8, ok: 8, loud: 0, mismatches: 0 }],
    ['d72-outer-spaces/android-forms-d72-fix.json', 'forms', { cases: 58, ok: 55, loud: 2, mismatches: 1 }],
    ['d72-outer-spaces/android-rn-forms-d72-fix.json', 'forms', { cases: 3, ok: 2, loud: 0, mismatches: 1 }],
    ['android-changed-a136-4.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-changed-a136-5.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-changed-a136-6.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-changed-a140-1.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-forms-a83b-1.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-forms-a83b-2.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-forms-a83b-3.json', 'forms', { cases: 1, ok: 1, loud: 0, mismatches: 0 }],
    ['android-changed-a141-4.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-changed-a141-5.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-changed-a141-6.json', 'visibility', { cases: 3, ok: 3, loud: 0, mismatches: 0 }],
    ['android-changed-a145-1.json', 'visibility', { cases: 9, ok: 8, loud: 0, mismatches: 1 }],
    ['android-changed-a145-2.json', 'visibility', { cases: 9, ok: 8, loud: 0, mismatches: 1 }],
    ['android-changed-a145-3.json', 'visibility', { cases: 9, ok: 8, loud: 0, mismatches: 1 }],
    ['android-changed-3btn-1.json', 'visibility', { cases: 9, ok: 8, loud: 0, mismatches: 1 }],
    ['android-changed-3btn-2.json', 'visibility', { cases: 9, ok: 8, loud: 0, mismatches: 1 }],
    ['android-changed-3btn-3.json', 'visibility', { cases: 9, ok: 8, loud: 0, mismatches: 1 }],
    ['android-bands-3btn-1.json', 'visibility', { cases: 5, ok: 5, loud: 0, mismatches: 0 }],
    ['android-dialog-edge-w9-1.json', 'visibility', { cases: 3, ok: 2, loud: 1, mismatches: 0 }],
    ['android-dialog-edge-w9-2.json', 'visibility', { cases: 3, ok: 2, loud: 1, mismatches: 0 }],
    ['android-dialog-edge-w9-3.json', 'visibility', { cases: 3, ok: 2, loud: 1, mismatches: 0 }],
    ['android-dialog-edge-w9-4.json', 'visibility', { cases: 3, ok: 2, loud: 1, mismatches: 0 }],
    ['android-dialog-edge-w9-5.json', 'visibility', { cases: 3, ok: 2, loud: 1, mismatches: 0 }],
    ['android-dialog-edge-w9-6.json', 'visibility', { cases: 3, ok: 2, loud: 1, mismatches: 0 }],
  ])('%s (--groups %s): every case not ok known, the counts as recorded', { timeout: 60_000 }, async (record, groups, want) => {
    const { code, out } = await rejudgeInProcess(record, groups);
    const header = /^# Live golden: (\d+) cases, (\d+) ok, (\d+) loud, (\d+) mismatches \((\d+) not known\), (\d+) skipped$/m.exec(out);
    expect(header, out.slice(0, 2000)).not.toBeNull();
    const [, cases, ok, loud, mismatches, notKnown, skipped] = header!.map(Number);
    const { preD43a, preD43Wda, preD72, ...counts } = want as typeof want & { preD43a?: true; preD43Wda?: true; preD72?: true };
    expect({ cases, ok, loud, mismatches, notKnown, skipped }).toEqual({ notKnown: 0, skipped: 0, ...counts });
    const stale = [...out.matchAll(PRE_D43A_LOUD)].map((m) => m[1]);
    expect(stale.sort()).toEqual(preD43a ? ['b1d', 'b7'] : []);
    expect([...out.matchAll(PRE_D72_G2)].map((m) => m[1])).toEqual(preD72 ? ['Known but ok this run', 'FIXED, not intermittent — strike off live-known.ts'] : []);
    expect(out.replace(PRE_D43A_LOUD, '').replace(PRE_D72_G2, '')).not.toMatch(/NOT known|FIXED, not intermittent/);
    expect([...out.matchAll(PRE_D43_WDA_LOUD)].map((m) => m[1]).sort()).toEqual(preD43Wda ? ['b1d', 'b7'] : []);
    expect(code, out.slice(-2000)).toBe(preD72 ? 1 : 0);
  });
});

describe('an Android React Native run: a LOUD live-known.ts does not file fails it (live-cases.ts#summarize)', () => {
  const recordOf = (name: string): RunRecord => JSON.parse(readFileSync(resolve(ROOT, pathOf(name)), 'utf8')) as RunRecord;
  const rejudged = (record: RunRecord, groups = 'forms,visibility') => rejudgeRecord(record, 'r.json', { groups: groups.split(',') });
  const LOUDS = 'LOUD, not known — it fails an Android React Native run: uiautomator rn4, uiautomator tap:rn-field.N, uiautomator tap:rn-field.M';

  it.each(['android-rn-field-055c666.json', 'android-rn-field-97de1b9.json'])('%s: its three false refusals named, exit 1', async (name) => {
    const { code, out } = await rejudgeInProcess(name, 'forms,visibility');
    expect(out).toContain('# Live golden: 9 cases, 6 ok, 3 loud, 0 mismatches (0 not known), 0 skipped\n');
    expect(out).toContain(`\n${LOUDS}\n`);
    expect(code).toBe(1);
  });

  it('d75-reading-order/rn-fix-1.json, no LOUD: still passes', async () => {
    const { lines, failures, exitCode } = await rejudged(recordOf('d75-reading-order/rn-fix-1.json'), 'visibility');
    expect(lines.find((l) => l.startsWith('# Live golden:'))).toMatch(/ 0 loud, 0 mismatches /);
    expect({ failures, exitCode }).toEqual({ failures: [], exitCode: 0 });
  });

  it('the same LOUDs in a native, an iOS or a --side run: none fails it', async () => {
    const record = recordOf('android-rn-field-055c666.json');
    const results = await rejudgedResults(record, { groups: ['forms', 'visibility'] });
    const of = (r: Partial<RunRecord>) => summarizeRecord({ ...record, ...r }, results, { sources: ['uiautomator'], side: r.side ?? record.side }).failures;
    expect(of({})).toEqual([LOUDS]);
    expect(of({ app: 'native' })).toEqual([]);
    expect(of({ app: undefined })).toEqual([]);
    expect(of({ platform: 'ios' })).toEqual([]);
    expect(of({ side: '<scratch>/base' })).toEqual([]);
  });

  const loud = async (id: string, verdict: Partial<LiveVerdict>) => {
    const [c] = await selectCases({ platform: 'android', app: 'react-native', groups: ['visibility'], only: [id] });
    return summarizeRecord({ platform: 'android', app: 'react-native', side: THIS_CHECKOUT, results: [] }, [{ source: 'uiautomator', c: c!, verdict: { outcome: 'LOUD', why: 'w', ...verdict }, replies: [] }], { sources: ['uiautomator'], side: THIS_CHECKOUT });
  };

  it('rn-wrapper\'s O refused under its own wrapper is known (ADR 0015 residual 6); by another rule, or a no-state, it is not', async () => {
    const known = await loud('tap:rn-wrapper.O', { cls: 'tap-refused', kind: 'refused' });
    expect({ failures: known.failures, exitCode: known.exitCode }).toEqual({ failures: [], exitCode: 0 });
    expect(known.lines.join('\n')).toContain('[known: residual:ADR 0015 residual 6');
    expect((await loud('tap:rn-wrapper.O', { cls: 'tap-refused', kind: 'other' })).failures).toEqual(['LOUD, not known — it fails an Android React Native run: uiautomator tap:rn-wrapper.O']);
    expect((await loud('tap:rn-wrapper.H', { cls: 'tap-refused', kind: 'refused' })).exitCode).toBe(1);
    expect((await loud('tap:rn-wrapper.H', { cls: 'no-state' })).failures).toEqual([expect.stringMatching(/^NO FIRST STATE/)]);
  });
});

describe('T15: the hedged stops of a visibility run, counted in its summary', () => {
  const FINAL_AB = 't11-carousel-visible/final-ab';
  const hedgedLines = (out: string) => out.split('\n').filter((l) => l.startsWith('Hedged stops: '));
  it('harm-visibility-fix-1.json: 1 of 32, held, its case marked', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess(`${FINAL_AB}/harm-visibility-fix-1.json`, 'visibility');
    expect(hedgedLines(out)).toEqual(['Hedged stops: 1 of 32 visible stops (target whole, ok: 1 — held 1; cut, LOUD: 0): uiautomator scroll:scroll-sticky-cut.R.fully']);
    const marked = out.split('\n').filter((l) => l.includes(' (hedged: '));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatch(/^- ok scroll:scroll-sticky-cut\.R\.fully .* \(hedged: held\)$/);
    expect(code).toBe(0);
  });
  it.each(['harm-visibility-base-1.json', 'harm-visibility-base-2.json'])('%s: 0 of 32 — the line printed, every bucket 0', { timeout: 60_000 }, async (record) => {
    const { out } = await rejudgeInProcess(`${FINAL_AB}/${record}`, 'visibility');
    expect(hedgedLines(out)).toEqual(['Hedged stops: 0 of 32 visible stops (target whole, ok: 0; cut, LOUD: 0)']);
    expect(out).not.toContain(' (hedged: ');
  });
  it('a carousel run with a hedge (two-fix-1, lv-d62-drop-two hedged with C cut): no line, no mark', { timeout: 60_000 }, async () => {
    const { out } = await rejudgeInProcess(`${FINAL_AB}/two-fix-1.json`, 'carousel');
    expect(out).toMatch(/^- \S+ (?:\(\S+\) )?lv-d62-drop-two /m);
    const recorded = JSON.parse(readFileSync(resolve(ROOT, pathOf(`${FINAL_AB}/two-fix-1.json`)), 'utf8')) as RunRecord;
    expect(recorded.results.flatMap((r) => r.replies).filter((x) => hedgedLead(x)?.preT17 === true)).toHaveLength(1);
    expect(hedgedLines(out)).toEqual([]);
    expect(out).not.toContain(' (hedged: ');
  });
  it('a forms run with a scroll stop (android-forms-d40-1): no line, its summary as before T15', { timeout: 60_000 }, async () => {
    const { out } = await rejudgeInProcess('android-forms-d40-1.json', 'forms');
    expect(out).toMatch(/visible (?:by the tree )?after \d+ swipes?/);
    expect(hedgedLines(out)).toEqual([]);
  });
});

describe('the flush probe\'s live records on a deep cut: a probe, then one reveal', () => {
  it.each([1, 2, 3, 4, 5, 6, 7])('android-vis-r1023-lv2-%i.json: S.fully a probe of ~60 px, then a reveal that leaves S whole', (n) => {
    const record = JSON.parse(readFileSync(new URL(`../../docs/truth/live-records/android-vis-r1023-lv2-${n}.json`, import.meta.url), 'utf8')) as {
      results: { id: string; replies: string[]; state: { strokes: { view: string; from: number; to: number }[]; frames: Record<string, { y: number; height: number }> } }[];
    };
    const s = record.results.find((c) => c.id === 'scroll:scroll-bounded-flush.S.fully')!;
    expect(s.replies).toEqual(['Element id:"lab.scroll-bounded-flush.S" fully visible after 2 swipes', 'Tapped id:"lab.scroll-bounded-flush.S"']);
    const [probe, reveal] = s.state.strokes;
    expect(s.state.strokes).toHaveLength(2);
    expect(probe).toMatchObject({ view: 'lower', from: 0 });
    expect(probe.to).toBeGreaterThanOrEqual(50);
    expect(probe.to).toBeLessThan(154);
    expect(reveal).toMatchObject({ view: 'lower', from: probe.to });
    expect(reveal.to).toBeGreaterThanOrEqual(154);
    const S = s.state.frames.S;
    expect(S.y).toBeGreaterThanOrEqual(1046);
    expect(S.y + S.height).toBeLessThanOrEqual(1541);
  });
});

/** Older records dismissed the sheet; live-known.ts pins the later unmoved stop, so they read NOT known. */
const R6_IDB = ['scroll:sheet-background.A', 'scroll:sheet-background.B'];

describe('live.ts --rejudge over the committed iOS records of the src before the feeler', () => {
  it.each([
    ['ios-idb-sheet-a5-1.json', 'visibility', { cases: 18, ok: 14, loud: 2, mismatches: 2 }, []],
    ['ios-idb-sheet-a5-2.json', 'visibility', { cases: 18, ok: 14, loud: 2, mismatches: 2 }, []],
    ['ios-vis-r9-final-sanity.json', 'visibility', { cases: 78, ok: 66, loud: 2, mismatches: 10 }, []],
    ['ios-vis-r14-lv3.json', 'visibility', { cases: 149, ok: 113, loud: 5, mismatches: 31 }, A38B_IDB],
  ] as const)('%s (--groups %s): sheet-background\'s A and B LOUD, marked not known; everything else as HEAD knows it', { timeout: 60_000 }, async (record, groups, want, unknownIds) => {
    const { code, out } = await rejudgeInProcess(record, groups);
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${unknownIds.length} not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual([...unknownIds].sort());
    const marked = [...out.matchAll(/^- (?:MISMATCH|LOUD) (?:\([A-Za-z-]+\) )?(\S+) .*\[NOT known: presented-changed on refused, where KNOWN pins presented-stroke on not found .*$/gm)].map((m) => m[1]);
    expect(marked.sort()).toEqual([...R6_IDB].sort());
    expect(out.match(/NOT known/g)).toHaveLength(R6_IDB.length);
    expect(code).toBe(unknownIds.length > 0 ? 1 : 0);
  });
});

/** Fixed since and struck off live-known.ts: older records read them not known. */
const BLUR_WDA = ['tap:blur-menu-grouped.A', 'scroll:blur-menu-grouped.A', 'tap:blur-menu-grouped.B', 'scroll:blur-menu-grouped.B', 'scroll:blur-menu-grouped.C', 'tap:blur-menu-grouped.D', 'scroll:blur-menu-grouped.D'];

describe('live.ts --rejudge over the committed iOS records of the src before the in-window backdrop', () => {
  it.each([
      ['ios-vis-r8-l4-4.json', 'visibility', { cases: 40, ok: 13, loud: 2, mismatches: 25 }],
      ['ios-vis-r9-l4w-2.json', 'visibility', { cases: 40, ok: 15, loud: 0, mismatches: 25 }],
      ['ios-vis-r9-final-2.json', 'visibility', { cases: 40, ok: 15, loud: 0, mismatches: 25 }],
  ] as const)('%s (--groups %s): blur-menu-grouped\'s WDA cases not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, groups, want) => {
    const { code, out } = await rejudgeInProcess(record, groups);
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${BLUR_WDA.length} not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual([...BLUR_WDA].sort());
    expect(code).toBe(1);
  });
});

describe("live.ts --rejudge over the committed Android records of A136's first slice", () => {
  it.each(['android-changed-a136-1.json', 'android-changed-a136-2.json', 'android-changed-a136-3.json'])(
    "%s: views-actionbar-swap's claim not known, the other two ok",
    { timeout: 60_000 },
    async (record) => {
      const { code, out } = await rejudgeInProcess(record, 'visibility');
      expect(out).toMatch(/^# Live golden: 3 cases, 2 ok, 0 loud, 1 mismatches \(1 not known\), 0 skipped$/m);
      const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
      expect(unknown).toEqual(['changed:views-actionbar-swap']);
      expect(code).toBe(1);
    },
  );
});

describe("live.ts --rejudge over the committed Android records of A139's measurement", () => {
  it.each(['android-changed-a139-1.json', 'android-changed-a139-2.json', 'android-changed-a139-3.json'])(
    "%s: views-appcompat-swap's and views-chrome-swap's claims not known",
    { timeout: 60_000 },
    async (record) => {
      const { code, out } = await rejudgeInProcess(record, 'visibility');
      expect(out).toMatch(/^# Live golden: 2 cases, 0 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
      const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
      expect(unknown).toEqual(['changed:views-appcompat-swap', 'changed:views-chrome-swap']);
      expect(code).toBe(1);
    },
  );
});

describe("live.ts --rejudge over the committed Android records of A139's rule and A141's measurement", () => {
  it.each([
    ['android-changed-a139-4.json', { cases: 2, ok: 1 }],
    ['android-changed-a139-5.json', { cases: 2, ok: 1 }],
    ['android-changed-a139-6.json', { cases: 2, ok: 1 }],
    ['android-changed-a141-1.json', { cases: 3, ok: 2 }],
    ['android-changed-a141-2.json', { cases: 3, ok: 2 }],
    ['android-changed-a141-3.json', { cases: 3, ok: 2 }],
  ] as const)("%s: views-chrome-swap's claim not known, the others ok", { timeout: 60_000 }, async (record, want) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, 0 loud, 1 mismatches \\(1 not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown).toEqual(['changed:views-chrome-swap']);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS records of LE2\'s chooser before the merge', () => {
  it.each([
    ['ios-vis-r16-le2-2.json', { cases: 12, ok: 7, loud: 1, mismatches: 4 }],
    ['ios-vis-r16-le2-3.json', { cases: 12, ok: 8, loud: 1, mismatches: 3 }],
  ] as const)('%s: chooser-over-list R\'s WDA strokes not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, want) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility,dismissal');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(1 not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown).toEqual(['scroll:chooser-over-list.R']);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS records of the src before A38a\'s fix', () => {
  it.each([['ios-vis-r16-merge-1.json'], ['ios-vis-r16-merge-2.json']] as const)(
    '%s: blur-menu-unhidden\'s idb A, B, D not known, everything else as HEAD knows it',
    { timeout: 60_000 },
    async (record) => {
      const { code, out } = await rejudgeInProcess(record, 'visibility');
      expect(out).toMatch(/^# Live golden: 72 cases, 51 ok, 1 loud, 20 mismatches \(6 not known\), 0 skipped$/m);
      expect(notKnown(out).sort()).toEqual(['A', 'B', 'D'].flatMap((t) => [`scroll:blur-menu-unhidden.${t}`, `tap:blur-menu-unhidden.${t}`]).sort());
      expect(code).toBe(1);
    },
  );
});

describe('live.ts --rejudge over the committed record of the src before D50\'s fix', () => {
  it('ios-idb-ensure-d30-1.json: h2 not known, h1 and h3 ok', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-idb-ensure-d30-1.json', 'ensure');
    expect(out).toMatch(/^# Live golden: 3 cases, 2 ok, 0 loud, 1 mismatches \(1 not known\), 0 skipped$/m);
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown).toEqual(['h2']);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed records of the src before D51\'s fix', () => {
  it.each([['ios-idb-forms-d37-1.json'], ['ios-wda-forms-d37-1.json'], ['android-forms-d37-1.json']] as const)(
    '%s: f11 not known, f12–f14 ok',
    { timeout: 60_000 },
    async (record) => {
      const { code, out } = await rejudgeInProcess(record, 'forms');
      expect(out).toMatch(/^# Live golden: 4 cases, 3 ok, 0 loud, 1 mismatches \(1 not known\), 0 skipped$/m);
      const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
      expect(unknown).toEqual(['f11']);
      expect(code).toBe(1);
    },
  );
});

describe('live.ts --rejudge over the committed record of the src before D61\'s fix', () => {
  it('ios-idb-forms-l7-1.json: g3 not known, g2 known, the rest ok', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-idb-forms-l7-1.json', 'forms');
    expect(out).toMatch(/^# Live golden: 18 cases, 16 ok, 0 loud, 2 mismatches \(1 not known\), 0 skipped$/m);
    expect(notKnown(out)).toEqual(['g3']);
    expect(out).toMatch(/^- MISMATCH \(failed-holds\) g2 .*\[known: residual:ADR 0034 residual 10 — /m);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS record of the src before L2\'s fix', () => {
  it('ios-forms-r8-l2-before.json: k6 and k7 not known, the form submitted', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-forms-r8-l2-before.json', 'forms');
    expect(out).toMatch(/^# Live golden: 2 cases, 0 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown).toEqual(['k6', 'k7']);
    expect(out).toMatch(/the form was SUBMITTED/);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS records of L4\'s fix before its review\'s fixes', () => {
  it.each([
    ['ios-vis-r8-l4-1.json'],
    ['ios-vis-r8-l4-2.json'],
  ] as const)('%s: C\'s three strokes not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(/^# Live golden: 40 cases, 10 ok, 2 loud, 28 mismatches \(10 not known\), 0 skipped$/m);
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual(['scroll:blur-menu.C', 'scroll:blur-menu.C', 'scroll:blur-menu-grouped.C', ...BLUR_WDA].sort());
    expect(code).toBe(1);
  });
  it('ios-vis-r8-l4-3.json: idb\'s tap of A LOUD, its last tree read failed; nothing else not ok unknown', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-vis-r8-l4-3.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 40 cases, 13 ok, 3 loud, 24 mismatches \(7 not known\), 0 skipped$/m);
    expect(out).toMatch(/^- LOUD \(no-refusal\) tap:blur-menu\.A blur-menu: .*ERROR Timed out after 5000ms waiting for element id:"lab\.blur-menu\.A" to appear/m);
    expect(out).not.toContain('FIXED');
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the first committed iOS record of L4\'s remaining half', () => {
  it('ios-vis-r9-l4w-1.json: idb\'s tap of A LOUD, its last tree read failed; W tapped under both sources', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-vis-r9-l4w-1.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 40 cases, 15 ok, 1 loud, 24 mismatches \(7 not known\), 0 skipped$/m);
    expect(out).toMatch(/^- LOUD \(no-refusal\) tap:blur-menu\.A blur-menu: .*ERROR Timed out after 5000ms waiting for element id:"lab\.blur-menu\.A" to appear/m);
    expect(out.match(/^- ok tap:blur-menu\.W blur-menu: tap W \(open\): fires it alone — Tapped id:"lab\.blur-menu\.W"$/gm)).toHaveLength(2);
    expect(out).not.toContain('FIXED');
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the first committed iOS record of round 9\'s final device check', () => {
  it('ios-vis-r9-final-1.json: idb\'s tap of A LOUD, its last tree read failed; W tapped under both sources', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-vis-r9-final-1.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 40 cases, 15 ok, 1 loud, 24 mismatches \(7 not known\), 0 skipped$/m);
    expect(out).toMatch(/^- LOUD \(no-refusal\) tap:blur-menu\.A blur-menu: .*ERROR Timed out after 5000ms waiting for element id:"lab\.blur-menu\.A" to appear/m);
    expect(out.match(/^- ok tap:blur-menu\.W blur-menu: tap W \(open\): fires it alone — Tapped id:"lab\.blur-menu\.W"$/gm)).toHaveLength(2);
    expect(out).not.toContain('FIXED');
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed Android record of B4-L1\'s first src', () => {
  it('android-vis-r9-b4l1-sticky.json: scroll-sticky-cut R fully not known, ended under the header', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('android-vis-r9-b4l1-sticky.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 18 cases, 16 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual(['scroll:scroll-sticky-cut.R.fully', 'scroll:tabbar-floating.F'].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS record of the src before the one-stroke stop reached the long list', () => {
  it('ios-wda-long-list-parked-1.json: the carry case a mismatch not known', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-wda-long-list-parked-1.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 6 cases, 5 ok, 0 loud, 1 mismatches \(1 not known\), 0 skipped$/m);
    expect(out).toMatch(/^- MISMATCH \(R-direction\) carry:sheet-long-list\.L /m);
    expect(out).not.toMatch(/^- MISMATCH \(R-direction\) carry:sheet-long-list\.L .*\[known/m);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS records of the src before the one-stroke stop', () => {
  it.each([
    ['ios-wda-bounded-long-list-11683c3-1.json', 'visibility', { cases: 15, ok: 14, loud: 0, mismatches: 1 }],
    ['ios-wda-bounded-long-list-11683c3-2.json', 'visibility', { cases: 15, ok: 14, loud: 0, mismatches: 1 }],
    ['ios-wda-bounded-long-list-11683c3-3.json', 'visibility', { cases: 15, ok: 14, loud: 0, mismatches: 1 }],
    ['ios-scroll-bounded-wda-2725e76-1.json', 'visibility', { cases: 12, ok: 11, loud: 0, mismatches: 1 }],
    ['ios-scroll-bounded-wda-2725e76-2.json', 'visibility', { cases: 12, ok: 11, loud: 0, mismatches: 1 }],
  ] as const)('%s (--groups %s): the turn of F not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, groups, want) => {
    const { code, out } = await rejudgeInProcess(record, groups);
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(1 not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown).toEqual(['turn:scroll-bounded.F']);
    expect(code).toBe(1);
  });
});

/** This set and the ones below were fixed or re-filed since: older records read them not known. */
const A5_IDB = [...['A', 'B', 'C', 'D'].map((t) => `scroll:sheet-medium.${t}`), 'scroll:sheet-medium-edges.H', 'scroll:sheet-medium-edges.G', 'scroll:sheet-background.A', 'scroll:sheet-background.B'];

const LE2_IDB = ['scroll:scroll-bounded.P.fully', 'scroll:scroll-bounded.S.fully'];

const LE3_IDB = ['scroll:scroll-sticky.R.fully'];
const LE3_WDA = ['scroll:scroll-sticky.R.fully'];

const LV3_IDB = ['scroll:tabbar-floating.R'];

const L4_IDB = ['tap:blur-menu.C', 'scroll:blur-menu.C', 'tap:blur-menu-grouped.C', 'scroll:blur-menu-grouped.C'];
const L4_WDA = ['tap:blur-menu.C', 'scroll:blur-menu.C'];

describe('live.ts --rejudge over the committed iOS records of the src before L4\'s reading-order covers', () => {
  it.each([
    ['ios-idb-vis-a5.json', { cases: 145, ok: 102, loud: 6, mismatches: 37 }, [...L4_IDB, ...LE2_IDB, ...LE3_IDB, ...LV3_IDB, ...A38B_IDB]],
    ['ios-wda-vis-r7final.json', { cases: 146, ok: 129, loud: 1, mismatches: 16 }, [...L4_WDA, ...LE3_WDA, ...BLUR_WDA]],
    ['ios-idb-vis-r7final.json', { cases: 145, ok: 102, loud: 6, mismatches: 37 }, [...L4_IDB, ...LE2_IDB, ...LE3_IDB, ...LV3_IDB, ...A38B_IDB]],
    ['ios-wda-vis-parked.json', { cases: 146, ok: 128, loud: 1, mismatches: 17 }, ['turn:scroll-bounded.F', ...L4_WDA, ...LE3_WDA, ...BLUR_WDA]],
    ['ios-vis-r8-l4-before.json', { cases: 40, ok: 7, loud: 2, mismatches: 31 }, [...L4_IDB, ...L4_WDA, ...BLUR_WDA]],
  ] as const)('%s: C\'s cases beneath the blur menus not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, want, unknownIds) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${unknownIds.length} not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual([...unknownIds].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS records of the src before idb\'s presented layer', () => {
  it.each([
    ['ios-vis-r23-ios-stop-e687fe83.json', 'visibility', { cases: 286, ok: 221, loud: 4, mismatches: 61 }, [...A5_IDB, ...L4_IDB, ...L4_WDA, ...LE2_IDB, ...LE3_IDB, ...LE3_WDA, ...LV3_IDB, ...BLUR_WDA, ...A38B_IDB]],
    ['ios-vis.json', 'visibility,dismissal', { cases: 310, ok: 244, loud: 4, mismatches: 62 }, [...A5_IDB, 'turn:scroll-bounded.F', ...L4_IDB, ...L4_WDA, ...LE2_IDB, ...LE3_IDB, ...LE3_WDA, ...LV3_IDB, ...BLUR_WDA, ...A38B_IDB]],
    ['ios-vis-2725e76.json', 'visibility,dismissal', { cases: 248, ok: 214, loud: 5, mismatches: 29 }, ['scroll:sheet-medium-edges.H', 'scroll:sheet-medium-edges.G', 'turn:scroll-bounded.F', 'tap:blur-menu.C', 'tap:blur-menu-grouped.C', 'tap:blur-menu.C', 'tap:blur-menu-grouped.A', 'tap:blur-menu-grouped.B', 'tap:blur-menu-grouped.D', ...LE2_IDB, ...LE3_IDB, ...LE3_WDA, ...LV3_IDB]],
  ] as const)('%s (--groups %s): idb\'s presented-layer cases (and L4\'s C) not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, groups, want, unknownIds) => {
    const { code, out } = await rejudgeInProcess(record, groups);
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${unknownIds.length} not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual([...unknownIds].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS records of the src before A38b\'s row stroke', () => {
  it.each([
    ['ios-idb-vis-r14-le2-1.json', { cases: 18, ok: 9, loud: 0, mismatches: 9 }],
    ['ios-idb-vis-r14-le2-2.json', { cases: 18, ok: 9, loud: 0, mismatches: 9 }],
    ['ios-vis-r16-r6-1.json', { cases: 47, ok: 34, loud: 0, mismatches: 13 }],
    ['ios-vis-r16-r6-2.json', { cases: 47, ok: 34, loud: 0, mismatches: 13 }],
  ] as const)('%s: idb\'s carousel-in-list C not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, want) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${A38B_IDB.length} not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual([...A38B_IDB].sort());
    expect(code).toBe(1);
  });
});

/** This case and the sets below were fixed since and struck off live-known.ts: older records read them not known. */
const VA1_CASE = 'scroll:scroll-sticky-cut.R.fully';

const LE1_CASES = ['scroll:scroll-bounded.P.fully', 'tap:scroll-bounded.S', 'scroll:scroll-bounded.S', 'scroll:scroll-bounded.S.fully', 'tap:carousel-in-list.C', 'scroll:carousel-in-list.C'];

const LV1_CASES = ['scroll:scroll-bounded.O', 'scroll:scroll-bounded.F', 'scroll:tabbar-floating.F'];

const FULL_SCREEN_DIALOG_CASES = ['A', 'B', 'C', 'D'].map((t) => `scroll:dialog-fullscreen.${t}`);

const notKnown = (out: string): string[] => [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);

describe('live.ts --rejudge over the committed Android record of the active-window hint, before LV1\'s fix', () => {
  it('android-vis-hint-ea070d2.json: LV1\'s two scroll-bounded cases not known', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('android-vis-hint-ea070d2.json', 'forms,visibility');
    expect(out).toMatch(/^# Live golden: 24 cases, 21 ok, 1 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    expect(notKnown(out).sort()).toEqual(['scroll:scroll-bounded.F', 'scroll:scroll-bounded.O']);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed Android visibility records of the src before LE1\'s fix', () => {
  it.each([
    ['android-vis.json', { cases: 111, ok: 98, loud: 3, mismatches: 10, dialog: [] }],
    ['android-vis-r7final.json', { cases: 137, ok: 120, loud: 3, mismatches: 14, dialog: FULL_SCREEN_DIALOG_CASES }],
  ] as const)('%s: LE1\'s six cases not known, and VA1\'s and LV1\'s', { timeout: 60_000 }, async (record, want) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    const unknown = [...LE1_CASES, VA1_CASE, ...LV1_CASES, ...want.dialog];
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${unknown.length} not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual(unknown.sort());
    expect(code).toBe(1);
  });
  it('android-vis-e98b87e-run1.json: as android-vis.json, but the three hung calls LOUD and bands N reading the hung tap of Q', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('android-vis-e98b87e-run1.json', 'visibility');
    const unknown = [...LE1_CASES, VA1_CASE, ...LV1_CASES.filter((c) => c !== 'scroll:tabbar-floating.F'), 'tap:bands.N'];
    expect(out).toMatch(new RegExp(`^# Live golden: 111 cases, 95 ok, 6 loud, 10 mismatches \\(${unknown.length} not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual(unknown.sort());
    expect(out.match(/^- LOUD .*MCP error -32001: Request timed out$/gm)).toHaveLength(3);
    expect(out).toMatch(/^- MISMATCH \(tap-refused-fired\) tap:bands\.N .*yet the app logged tap Q/m);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed Android records of round 9\'s src, before VA1\'s fix', () => {
  it.each([['android-vis-r9-b4l1.json'], ['android-vis-r9-final.json']] as const)('%s: VA1\'s case not known, and LV1\'s', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(/^# Live golden: 18 cases, 16 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    expect(notKnown(out).sort()).toEqual([VA1_CASE, 'scroll:tabbar-floating.F'].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed Android records of the src before the eyes on a "fully" claim', () => {
  it.each([
    ['android-vis.json', 'forms,visibility', { cases: 133, ok: 117, loud: 5, mismatches: 11, unknown: ['k7', ...LE1_CASES, VA1_CASE, ...LV1_CASES] }],
    ['android-k7-eyes-before-bd43fc66.json', 'forms', { cases: 1, ok: 0, loud: 0, mismatches: 1, unknown: ['k7'] }],
  ] as const)('%s (--groups %s): k7 not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, groups, want) => {
    const { code, out } = await rejudgeInProcess(record, groups);
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${want.unknown.length} not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual([...want.unknown].sort());
    expect(out).toMatch(/^- MISMATCH k7 .*fully visible after 1 swipe — 18 px of phone under the bar, unsaid/m);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the first committed records of FU1\'s fix, before kf1 and kf2 evidenced the panel', () => {
  it.each(['android-forms-r1023b-fu1-1.json', 'android-forms-r1023b-fu1-2.json', 'android-forms-r1023b-fu1-3.json'])('%s: kf1, kf2 and kf3 SKIP, no measured panel', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'forms');
    expect(out).toMatch(/^# Live golden: 3 cases, 0 ok, 0 loud, 0 mismatches \(0 not known\), 3 skipped$/m);
    for (const id of ['kf1', 'kf2', 'kf3']) expect(out).toMatch(new RegExp(`^- SKIP ${id} .*no measured panel \\(no IME region read at launch\\)`, 'm'));
    expect(code).toBe(0);
  });
});

describe('live.ts --rejudge over the committed calibration records of the src before the flush probe', () => {
  it.each([['cal12-d043e65-1.json'], ['cal12-d043e65-2.json']] as const)('%s: S, P.fully and S.fully not known', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(/^# Live golden: 7 cases, 4 ok, 0 loud, 3 mismatches \(3 not known\), 0 skipped$/m);
    expect(notKnown(out).sort()).toEqual(['scroll:scroll-bounded-flush.P.fully', 'scroll:scroll-bounded-flush.S', 'scroll:scroll-bounded-flush.S.fully']);
    expect(out).toMatch(/^- MISMATCH \(stop-claim\) scroll:scroll-bounded-flush\.S\.fully .*fully visible after 0 swipes/m);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed calibration records of #12\'s fix, before the flush probe', () => {
  it.each([['cal12-9c7885e-1.json'], ['cal12-9c7885e-2.json'], ['cal12-9c7885e-3.json']] as const)('%s: S\'s plain stop not known, the rest ok', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(/^# Live golden: 7 cases, 6 ok, 0 loud, 1 mismatches \(1 not known\), 0 skipped$/m);
    expect(notKnown(out)).toEqual(['scroll:scroll-bounded-flush.S']);
    expect(out).toMatch(/^- MISMATCH \(stop-claim\) scroll:scroll-bounded-flush\.S .*fully visible after 0 swipes/m);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed record of a --side run of b71cbbb, before the fixes of the scroll stop beneath a presented window and of k7', () => {
  it('android-vis-b71cbbb.json: the scroll cases beneath the dialog and the half sheet, and k7, not known, everything else as HEAD knows it', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('android-vis-b71cbbb.json', 'forms,visibility');
    expect(out).toMatch(/^# Live golden: 133 cases, 109 ok, 5 loud, 19 mismatches \(19 not known\), 0 skipped$/m);
    expect(notKnown(out).sort()).toEqual(['k7', ...LE1_CASES, VA1_CASE, ...LV1_CASES, ...['alert-dim', 'sheet-medium'].flatMap((c) => ['A', 'B', 'C', 'D'].map((t) => `scroll:${c}.${t}`))].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed iOS record of a --side run of b71cbbb', () => {
  it('ios-vis-b71cbbb.json: forms b4 and p2 not known, and the visibility cases the one-stroke stop and idb\'s presented layer fixed since', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-vis-b71cbbb.json', 'forms,visibility,dismissal');
    expect(out).toMatch(/^# Live golden: 350 cases, 272 ok, 13 loud, 65 mismatches \(31 not known\), 0 skipped$/m);
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual(['b4', 'p2', 'scroll:carousel-in-list.C', 'turn:scroll-bounded.F', ...A5_IDB, ...L4_IDB, ...L4_WDA, ...LE2_IDB, ...LE3_IDB, ...LE3_WDA, ...LV3_IDB, ...BLUR_WDA, ...A38B_IDB].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed records of the src before the parked cell content moved to its cell', () => {
  it.each([
    ['ios-long-list-r7-lab-1.json', { cases: 17, ok: 12, loud: 3, mismatches: 2, notKnown: 2 }, ['carry:sheet-long-list.L', 'scroll:sheet-long-list.L']],
    ['ios-long-list-r7-lab-2.json', { cases: 17, ok: 12, loud: 4, mismatches: 1, notKnown: 1 }, ['carry:sheet-long-list.L']],
    ['ios-wda-scroll-cells-659fdf00.json', { cases: 32, ok: 30, loud: 0, mismatches: 2, notKnown: 2 }, ['carry:sheet-long-list.L', 'scroll:sheet-long-list.L']],
  ] as const)('%s: L\'s WDA cases not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, want, unknownIds) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${want.notKnown} not known\\), 0 skipped$`, 'm'));
    const unknown = [...out.matchAll(/^- MISMATCH (?:\([A-Za-z-]+\) )?(\S+) (?!.*\[known).*$/gm)].map((m) => m[1]);
    expect(unknown.sort()).toEqual([...unknownIds].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed records of the src before the Views BottomSheetDialog was marked presented', () => {
  it.each([
    ['android-vis-dialogs.json', { cases: 26, ok: 18, loud: 0, mismatches: 8, notKnown: 8 }],
    ['android-vis-dialogs-scroll-run2.json', { cases: 8, ok: 0, loud: 0, mismatches: 8, notKnown: 8 }],
    ['android-vis-dialogs-scroll-run3.json', { cases: 8, ok: 0, loud: 0, mismatches: 8, notKnown: 8 }],
  ] as const)('%s: the bottom sheet dialog\'s four scroll cases not known, and the full-screen dialog\'s', { timeout: 60_000 }, async (record, want) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(${want.notKnown} not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual([...['A', 'B', 'C', 'D'].map((t) => `scroll:bottom-sheet-dialog.${t}`), ...FULL_SCREEN_DIALOG_CASES].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over the committed records of the src before the full-screen dialog was typed by the window manager', () => {
  it.each([
    ['android-vis-dialogs-r7final.json', { cases: 26, ok: 22, loud: 0, mismatches: 4 }],
    ['android-vis-r14-lv1.json', { cases: 140, ok: 131, loud: 5, mismatches: 4 }],
    ['android-vis-r1023-lv2-group.json', { cases: 140, ok: 130, loud: 6, mismatches: 4 }],
  ] as const)('%s: the full-screen dialog\'s four scroll cases not known, everything else as HEAD knows it', { timeout: 60_000 }, async (record, want) => {
    const { code, out } = await rejudgeInProcess(record, 'visibility');
    expect(out).toMatch(new RegExp(`^# Live golden: ${want.cases} cases, ${want.ok} ok, ${want.loud} loud, ${want.mismatches} mismatches \\(4 not known\\), 0 skipped$`, 'm'));
    expect(notKnown(out).sort()).toEqual([...FULL_SCREEN_DIALOG_CASES].sort());
    expect(code).toBe(1);
  });
});

describe('live.ts: a known case not intermittent that comes out ok fails the run (live-known.ts\'s ratchet)', () => {
  it('idb scroll:scroll-bounded.F read as WDA read it (known under idb, which lists no scroll view; WDA strokes inside `lower`, stops on F, the tap firing it): FIXED, exit 1', { timeout: 60_000 }, async () => {
    const ios = readLiveRecord('ios-vis.json');
    const wda = ios.results.find((r) => r.source === 'wda' && r.id === 'scroll:scroll-bounded.F')!;
    const dir = await mkdtemp(join(tmpdir(), 'live-rejudge-'));
    try {
      const file = join(dir, 'fixed.json');
      await writeFile(file, JSON.stringify({ ...ios, results: [{ ...wda, source: 'idb' }] }));
      const { code, out } = await rejudgeInProcess(file, 'visibility');
      expect(out).toMatch(/^# Live golden: 1 cases, 1 ok, 0 loud, 0 mismatches \(0 not known\)/m);
      expect(out).toContain('FIXED, not intermittent — strike off live-known.ts: idb scroll:scroll-bounded.F');
      expect(code).toBe(1);
      await writeFile(file, JSON.stringify({ ...ios, side: '/some/differential-cal-checkout', results: [{ ...wda, source: 'idb' }] }));
      expect((await rejudgeInProcess(file, 'visibility')).code).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('live.ts --rejudge over the committed record of absent:scroll-top-edge-end at main\'s src, before round 9\'s fix', () => {
  it('ios-vis-r9-absent-before.json: both sources end-unread, not known', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-vis-r9-absent-before.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 2 cases, 0 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    expect(notKnown(out)).toEqual(['absent:scroll-top-edge-end', 'absent:scroll-top-edge-end']);
    expect(code).toBe(1);
  });
});

describe('live.ts --rejudge over D40\'s forms records: every LOUD known by its rule and its kind', () => {
  it.each([
    ['ios-forms-d40-1.json', ['b1d', 'b7', 'p5', 'p5'], ['b1d', 'b7']],
    ['ios-rn-forms-d40-1.json', ['rf4', 'rf4'], []],
  ] as const)('%s: each LOUD [known:', { timeout: 60_000 }, async (record, louds, unmarked) => {
    const { code, out } = await rejudgeInProcess(record, 'forms');
    const marked = [...out.matchAll(/^- LOUD \((loud-untouched|loud-changed)\) (\S+) .*\[known: (?:bug|residual):[^\]]+\]$/gm)].map((m) => m[2]);
    expect(marked.sort()).toEqual([...louds].sort());
    expect([...out.matchAll(PRE_D43_WDA_LOUD)].map((m) => m[1]).sort()).toEqual([...unmarked]);
    expect(out.match(/^- LOUD /gm)).toHaveLength(louds.length + unmarked.length);
    expect(out).not.toMatch(/NOT known|FIXED, not intermittent/);
    expect(code).toBe(0);
  });

  const rejudgeOf = async (rec: LiveRecord, results: RecordedCase[]) => {
    const dir = await mkdtemp(join(tmpdir(), 'live-rejudge-'));
    try {
      const file = join(dir, 'mutated.json');
      await writeFile(file, JSON.stringify({ ...rec, results }));
      return await rejudgeInProcess(file, 'forms');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  it('iOS p5 with the app holding the value asked and the fill claiming it: FIXED, exit 1', { timeout: 60_000 }, async () => {
    const ios = readLiveRecord('ios-forms-d40-1.json');
    const p5 = ios.results.filter((r) => r.id === 'p5').map((r) => ({ ...withFieldValue(r, 'pin', '25801'), replies: ['Filled id:"lab.form-prefilled.pin" (1 character)'] }));
    const { code, out } = await rejudgeOf(ios, p5);
    expect(out).toMatch(/^# Live golden: 2 cases, 2 ok, 0 loud, 0 mismatches \(0 not known\)/m);
    expect(out).toContain('FIXED, not intermittent — strike off live-known.ts: idb p5, wda p5');
    expect(code).toBe(1);
  });

  it('RN rf4 with the whole value typed (no committed record reads it ok): intermittent — printed so, no FIXED, exit 0', { timeout: 60_000 }, async () => {
    const rn = readLiveRecord('ios-rn-forms-d40-1.json');
    const rf4 = rn.results.filter((r) => r.id === 'rf4').map((r) => withFieldValue(r, 'G', 'SK31 1200 0000'));
    const { code, out } = await rejudgeOf(rn, rf4);
    expect(out).toMatch(/^# Live golden: 2 cases, 2 ok, 0 loud, 0 mismatches \(0 not known\)/m);
    expect(out.match(/^- ok rf4 .*\[known \(intermittent\), ok this run: residual:ADR 0034 residual 2 /gm)).toHaveLength(2);
    expect(out).not.toMatch(/FIXED, not intermittent/);
    expect(code).toBe(0);
  });

  it('Android b1d and b7 with the field as the launch left it (D43a\'s refusal before the tap): each LOUD known, no NOT known', { timeout: 60_000 }, async () => {
    const android = readLiveRecord('android-forms-d40-1.json');
    const refused = android.results.filter((r) => r.id === 'b1d' || r.id === 'b7').map((r) => withFieldValue(r, 'name', r.launched.fields!.name.value));
    const { code, out } = await rejudgeOf(android, refused);
    const marked = [...out.matchAll(/^- LOUD \(loud-untouched\) (\S+) .*\[known: bug:2026-10-16-lab-android-type-text-types-a-prefix-then-fails-on-non-ascii\.md\]$/gm)].map((m) => m[1]);
    expect(marked.sort()).toEqual(['b1d', 'b7']);
    expect(out).not.toMatch(/NOT known|FIXED, not intermittent/);
    expect(code).toBe(0);
  });
});

describe('T16: the carousel group\'s device label, printed from the record', () => {
  const RECORD = 't11-carousel-visible/final-ab/control-fix-1.json';
  const recorded = () => JSON.parse(readFileSync(resolve(ROOT, pathOf(RECORD)), 'utf8')) as RunRecord;
  const round = (carry: number) => ({ pre: 438, preMs: 1_050, strokes: [carry, carry, carry, carry].map((c) => ({ carry: c, ms: 350 })), load: '0.10 0.20 0.30 1/1700 1' });
  const read = (carry: number, p50: number) => ({ t: '2026-11-10T12:00:00.000Z', rounds: [round(carry), round(140)], frames: { total: 90, janky: 2, p50, p90: 30 }, startCount: '11', hostLoad: '2.00 2.00 2.00' });
  const deviceLines = (lines: string[]) => lines.filter((l) => l.startsWith('Device: '));

  it('a record with no `deviceLabel` prints no Device line; one with it, the line last, and the rest and the exit code the same', { timeout: 60_000 }, async () => {
    const plain = await rejudgeRecord(recorded(), RECORD, { groups: ['carousel'] });
    expect(deviceLines(plain.lines)).toEqual([]);
    const labelled = await rejudgeRecord({ ...recorded(), deviceLabel: { before: read(60, 18), after: read(140, 22) } }, RECORD, { groups: ['carousel'] });
    expect(labelled.lines).toEqual([...plain.lines, 'Device: DISAGREE — before short 4/8, after fast 0/8 (frames p50 18 ms → 22 ms)', '']);
    expect(labelled.exitCode).toBe(plain.exitCode);
  });

  it('an older record holding the device\'s name under `device` prints no Device line', { timeout: 60_000 }, async () => {
    const OLD = 'android-hint-everywhere-9fa59ae-asserts.json';
    const old = JSON.parse(readFileSync(resolve(ROOT, pathOf(OLD)), 'utf8')) as RunRecord & { device?: unknown };
    expect(old.device).toBe('averi_lab emulator-5554');
    expect(deviceLines((await rejudgeRecord(old, OLD, { groups: ['forms'] })).lines)).toEqual([]);
  });

  it('the CLI refuses --device-read with --rejudge: a rejudge reads no device', { timeout: 60_000 }, async () => {
    const refused = await run(process.execPath, ['--import', 'tsx', 'scripts/truth/live.ts', '--rejudge', pathOf(RECORD), '--groups', 'carousel', '--device-read', 'none'], { cwd: ROOT }).then(
      () => '',
      (e: { stderr?: string }) => e.stderr ?? '',
    );
    expect(refused).toContain('--device-read: a rejudge reads no device; leave it out');
  });

  it('a failed read: unlabelled, loud in the summary, the exit code untouched', { timeout: 60_000 }, async () => {
    const plain = await rejudgeRecord(recorded(), RECORD, { groups: ['carousel'] });
    const failed = await rejudgeRecord({ ...recorded(), deviceLabel: { error: 'before: round 1: the lab app reported no carousel offset', side: 'before' } }, RECORD, { groups: ['carousel'] });
    expect(deviceLines(failed.lines)).toEqual(['Device: unlabelled — before: round 1: the lab app reported no carousel offset']);
    expect(failed.exitCode).toBe(plain.exitCode);
  });
});

describe("T20a: the chooser group's premise, printed from the record", () => {
  const RECORD = 't7b-chooser/review1-run-1.json';
  const recorded = () => JSON.parse(readFileSync(resolve(ROOT, pathOf(RECORD)), 'utf8')) as RunRecord;
  const facts = [{ fact: 'default' as const, state: 'fresh' as const, why: 'as recorded' }];
  const premiseLines = (lines: string[]) => lines.filter((l) => /^(?:Chooser premise|CHOOSER PREMISE|D55 \(Android\))/.test(l));

  it('a record with no `chooserPremise` prints no premise line; one with it, its lines byte for byte, last, and the rest the same', { timeout: 60_000 }, async () => {
    const plain = await rejudgeRecord(recorded(), RECORD, { groups: ['chooser'] });
    expect(plain.exitCode).toBe(0);
    expect(premiseLines(plain.lines)).toEqual([]);
    const lines = ['Chooser premise: fresh — as  recorded, not re-read ⏎', 'Chooser premise: WARN — 1 last-chosen lab entry (mAlways=false: no default; no reinstall clears it), first: 9d3a2b9 dev.averi.lab/.Twin'];
    const fresh = await rejudgeRecord({ ...recorded(), chooserPremise: { state: 'fresh', facts, lines } }, RECORD, { groups: ['chooser'] });
    expect(fresh.lines).toEqual([...plain.lines, ...lines, '']);
    expect(fresh.exitCode).toBe(0);
  });

  it('a stale premise fails the run, its cases judged as before; an unread one leaves the exit code untouched', { timeout: 60_000 }, async () => {
    const plain = await rejudgeRecord(recorded(), RECORD, { groups: ['chooser'] });
    const lines = ['CHOOSER PREMISE: stale — 0 handlers for averilab://shared/open, not 2 — the run fails', 'D55 (Android): averilab://shared/open has 0 handlers'];
    const stale = await rejudgeRecord({ ...recorded(), chooserPremise: { state: 'stale', facts, lines } }, RECORD, { groups: ['chooser'] });
    expect(stale.lines).toEqual([...plain.lines, ...lines, '']);
    expect(stale.exitCode).toBe(1);
    expect(stale.failures).toEqual([lines.join(' | ')]);
    const warn = 'Chooser premise: WARN — 1 last-chosen lab entry (mAlways=false: no default; no reinstall clears it), first: 9d3a2b9 dev.averi.lab/.Twin';
    const warned = await rejudgeRecord({ ...recorded(), chooserPremise: { state: 'stale', facts, lines: [...lines, warn] } }, RECORD, { groups: ['chooser'] });
    expect(warned.failures).toEqual([lines.join(' | ')]);
    const unread = await rejudgeRecord({ ...recorded(), chooserPremise: { state: 'unread', facts, lines: ['Chooser premise: unread — x'] } }, RECORD, { groups: ['chooser'] });
    expect(unread.exitCode).toBe(0);
  });

  it('a selection with no chooser case (`--groups forms`): a stale premise in the record prints nothing and fails nothing', { timeout: 60_000 }, async () => {
    const lines = ['CHOOSER PREMISE: stale — 0 handlers for averilab://shared/open, not 2 — the run fails'];
    const forms = await rejudgeRecord({ ...recorded(), chooserPremise: { state: 'stale', facts, lines } }, RECORD, { groups: ['forms'] });
    const plain = await rejudgeRecord(recorded(), RECORD, { groups: ['forms'] });
    expect(forms.lines).toEqual(plain.lines);
    expect(premiseLines(forms.lines)).toEqual([]);
    expect(forms.exitCode).toBe(0);
  });
});

describe('D89: the pressed group\'s measurement, rejudged', () => {
  it.each(['android-pressed-d89-1.json', 'android-pressed-d89-2.json', 'android-pressed-d89-3.json'])('%s: card-tall both ways and dialog-carousel-cut pressed, open did not', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'pressed');
    expect(out).toMatch(/^# Live golden: 4 cases, 1 ok, 0 loud, 3 mismatches \(3 not known\), 0 skipped$/m);
    expect([...out.matchAll(/^- (\S+)(?: \((\S+)\))? (pressed:\S+) /gm)].map(([, outcome, cls, id]) => `${outcome} ${cls ?? ''} ${id}`)).toEqual([
      'ok  pressed:open.up',
      'MISMATCH stroke-pressed pressed:card-tall.down',
      'MISMATCH stroke-pressed pressed:card-tall.up',
      'MISMATCH stroke-pressed pressed:dialog-carousel-cut.down',
    ]);
    expect(code).toBe(1);
  });
});

describe('D91: the pressed group on iOS, rejudged', () => {
  it.each([
    'ios-idb-pressed-d89-1.json', 'ios-idb-pressed-d89-2.json', 'ios-idb-pressed-d89-3.json',
    'ios-wda-pressed-d89-1.json', 'ios-wda-pressed-d89-2.json', 'ios-wda-pressed-d89-3.json',
  ])('%s: card-tall both ways pressed, open did not', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'pressed');
    expect(out).toMatch(/^# Live golden: 3 cases, 1 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    expect([...out.matchAll(/^- (\S+)(?: \((\S+)\))? (pressed:\S+) /gm)].map(([, outcome, cls, id]) => `${outcome} ${cls ?? ''} ${id}`)).toEqual([
      'ok  pressed:open.down',
      'MISMATCH stroke-pressed pressed:card-tall.down',
      'MISMATCH stroke-pressed pressed:card-tall.up',
    ]);
    expect(code).toBe(1);
  });
});

describe('D90: the pressed group after the fix, rejudged', () => {
  it.each(['android-pressed-d90-1.json', 'android-pressed-d90-2.json', 'android-pressed-d90-3.json'])('%s: nothing pressed', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'pressed');
    expect(out).toMatch(/^# Live golden: 4 cases, 4 ok, 0 loud, 0 mismatches \(0 not known\), 0 skipped$/m);
    expect(out).toContain('drawn (976,1776)→(976,444)');
    expect(out).toContain('unread-across: nothing pressed — 0 touch(es)');
    expect(code).toBe(0);
  });
});

describe('D91: the strokes inside a scroll view whose axis the dump does not tell, rejudged', () => {
  it.each(['android-pressed-d91-1.json', 'android-pressed-d91-2.json', 'android-pressed-d91-3.json'])('%s: every stroke pressed C, unread and read', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'pressed');
    expect(out).toMatch(/^# Live golden: 2 cases, 0 ok, 0 loud, 2 mismatches \(2 not known\), 0 skipped$/m);
    expect(out).toContain(`unread-untold: the strokes pressed ${Array(6).fill('tap C').join(', ')} — 6 touch(es)`);
    expect(out).toContain('read-untold: the strokes pressed tap C, tap C, tap C — 3 touch(es)');
    expect(code).toBe(1);
  });

  it.each(['android-pressed-d91-fixed-1.json', 'android-pressed-d91-fixed-2.json', 'android-pressed-d91-fixed-3.json'])('%s: every stroke ran beside C and pressed nothing', { timeout: 60_000 }, async (record) => {
    const { code, out } = await rejudgeInProcess(record, 'pressed');
    expect(out).toMatch(/^# Live golden: 2 cases, 2 ok, 0 loud, 0 mismatches \(0 not known\), 0 skipped$/m);
    expect(out).toContain('unread-untold: nothing pressed — 6 touch(es) at (439,1246)');
    expect(out).toContain('read-untold: nothing pressed — 3 touch(es) at (439,1246)');
    expect(code).toBe(0);
  });
});

describe('ADR 0021 residual 1 again: Gate C\'s WDA visibility run of d7762d29, rejudged', () => {
  it('ios-wda-vis-d7762d29.json: 7 mismatches, the carry case\'s not known', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-wda-vis-d7762d29.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 190 cases, 183 ok, 0 loud, 7 mismatches \(1 not known\), 0 skipped$/m);
    expect(out).toMatch(/^- MISMATCH \(R-direction\) carry:sheet-long-list\.L /m);
    expect(out).not.toMatch(/^- MISMATCH \(R-direction\) carry:sheet-long-list\.L .*\[known/m);
    expect(code).toBe(1);
  });
});

describe('ADR 0021 residual 2 at an edge: Gate C\'s WDA visibility run of dc073553, rejudged', () => {
  it('ios-wda-vis-dc073553.json: 7 mismatches, every one known', { timeout: 60_000 }, async () => {
    const { code, out } = await rejudgeInProcess('ios-wda-vis-dc073553.json', 'visibility');
    expect(out).toMatch(/^# Live golden: 190 cases, 183 ok, 0 loud, 7 mismatches \(0 not known\), 0 skipped$/m);
    expect(out).toMatch(/^- MISMATCH \(stop-claim\) scroll:scroll-bounded\.S\.fully .*\[known/m);
    expect(code).toBe(0);
  });
});

describe('a record with no launch state (A226: a kf case SKIPped before its launch, Gboard docked)', () => {
  const state: LabState = { cell: 'form-keyboard-floating', ready: true, screen: { x: 0, y: 0, width: 1080, height: 2220 }, scale: 1, frames: {}, events: [] };
  const verdictOf = async (r: RunRecord['results'][number]) => (await rejudgedResults({ platform: 'android', side: 'this checkout', results: [r] }, { groups: ['forms'] })).map((x) => x.verdict);

  it('with its skip: SKIP, the skip\'s words, no judge asked', async () => {
    const skip = "Gboard docked before the launch (its keyboard_mode 1, floating is 3): float it by Gboard's own menu, by taps (the Floating toggle); no adb setting does it";
    expect(await verdictOf({ source: 'uiautomator', id: 'kf1', skip, replies: [], after: [], state: undefined })).toEqual([{ outcome: 'SKIP', why: skip }]);
  });

  it('with a state but neither a launch state nor a skip: LOUD, named as no record run-case.ts writes', async () => {
    expect(await verdictOf({ source: 'uiautomator', id: 'kf1', replies: ['x', 'y'], after: [], state })).toEqual([
      { outcome: 'LOUD', why: 'no launch state for kf1 and no skip: not a record run-case.ts writes' },
    ]);
  });
});

describe('a broken averi replayed over committed records, the app left as launched: no case that expects a refusal calls it one', () => {
  const RECORDS = [
    ['ios-forms-d40-1.json', 'forms'],
    ['ios-idb-dismissal-r7final.json', 'dismissal'],
    ['ios-idb-pressed-d89-1.json', 'pressed'],
    ['android-pressed-d91-1.json', 'pressed'],
    ['android-vis-r7final.json', 'forms,visibility'],
  ] as const;
  const broken = async (record: string, groups: string, reply: string) => {
    const recorded = JSON.parse(readFileSync(resolve(ROOT, pathOf(record)), 'utf8')) as RunRecord;
    const results = recorded.results.map((r) => ({ ...r, replies: r.replies.map(() => reply), after: r.after.map(() => r.launched), state: r.launched, late: undefined }));
    return rejudgeRecord({ ...recorded, results }, record, { groups: groups.split(',') });
  };
  it.each(RECORDS.flatMap(([record, groups]) => [
    [record, groups, 'ERROR (thrown) MCP error -32001: Request timed out'],
    [record, groups, "ERROR Cannot read properties of undefined (reading 'rect')"],
  ] as const))('%s (--groups %s), every reply %s: none ok, the run fails', { timeout: 60_000 }, async (record, groups, reply) => {
    const { lines, exitCode } = await broken(record, groups, reply);
    expect(lines.filter((l) => l.startsWith('- ok'))).toEqual([]);
    expect(lines.some((l) => l.startsWith('- MISMATCH (harness-fault) '))).toBe(true);
    expect(exitCode).toBe(1);
  });
  it.each(RECORDS.flatMap(([record, groups]) => [
    [record, groups, 'ERROR Command failed (exit 1): idb ui tap 201 700'],
    [record, groups, 'ERROR Timed out after 5000ms waiting for element id:"lab.x" to appear\n  (last UI tree read failed: Command failed (exit 1): idb ui describe-all)'],
    [record, groups, '1/1 asserts FAILED\nFAIL  element id:"lab.x" exists — not found within 3 s (last UI tree read failed: idb: no companion)'],
  ] as const))('%s (--groups %s), every reply %s: none ok, no refusal averi words', { timeout: 60_000 }, async (record, groups, reply) => {
    const { lines } = await broken(record, groups, reply);
    expect(lines.filter((l) => l.startsWith('- ok') || l.includes('(harness-fault)'))).toEqual([]);
    expect(lines.some((l) => l.startsWith('- LOUD (no-refusal) '))).toBe(true);
  });
  it('the React Native record, one call each in turn a wait whose last tree read failed: every such run fails', { timeout: 60_000 }, async () => {
    const recorded = JSON.parse(readFileSync(resolve(ROOT, pathOf('a234-react-native/android-rn.json')), 'utf8')) as RunRecord;
    const reply = 'ERROR Timed out after 5000ms waiting for element id:"lab.x" to appear\n  (last UI tree read failed: Command failed (exit 1): adb exec-out uiautomator dump)';
    const passed: string[] = [];
    const single = recorded.results.filter((r) => r.skip === undefined && r.replies.length === 1);
    expect(single.length).toBeGreaterThan(12);
    for (const one of single) {
      const results = recorded.results.map((r) => (r === one ? { ...r, replies: [reply], after: [], state: r.launched, late: undefined } : r));
      const { exitCode } = await rejudgeRecord({ ...recorded, results }, 'x', { groups: ['forms', 'visibility', 'ensure', 'carousel'] });
      if (exitCode === 0) passed.push(one.id);
    }
    expect(passed).toEqual([]);
  });
});
