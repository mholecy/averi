import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expected, type Calibration } from '../../scripts/truth/calibrate.js';
import { LIVE_KNOWN } from '../../scripts/truth/live-known.js';
import { KNOWN } from '../differential/golden/files.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const table = JSON.parse(readFileSync(`${ROOT}scripts/truth/calibration.json`, 'utf8')) as Calibration;

const LIVE_ONLY: Readonly<Record<string, string>> = {
  '2026-10-22-lab-ios-wda-plain-stop-on-a-row-resting-a-fraction-of-a-point-centre-out.md': "a fling's rest a fraction of a point centre-out under WDA, live only (and intermittent)",
  '2026-10-15-lab-ios-type-text-cannot-type-non-ascii.md': '`idb ui text` refuses non-ASCII text, the field untouched: typing, live only',
  '2026-10-16-lab-android-type-text-types-a-prefix-then-fails-on-non-ascii.md': '`input text` types a prefix, then fails on non-ASCII text: typing, live only',
};

const AWAITING_LIVE: Readonly<Record<string, { note: string; why: string }>> = {};

const NOT_ON_THIS_BRANCH: readonly string[] = [];

const partiallyOpen = (field: 'open' | 'openLive', note: string, key: string, tbl: Calibration = table): boolean =>
  tbl.notes.some((e) => e.note === note && e.status === 'calibrate' && e.partial !== undefined && (e[field] ?? []).includes(key));

const OPEN_FIELD = { static: 'open', live: 'openLive' } as const;

function misfiled(entries: readonly { where: string; name: string }[], tbl: Calibration = table): string[] {
  const open = new Set(tbl.notes.filter((e) => expected(e) === 'OPEN-RED').map((e) => e.note));
  return entries
    .filter(({ where, name }) => !where.startsWith('calibration.json') && name.startsWith('bug:'))
    .filter(({ where, name }) => !(where.startsWith('live ') && AWAITING_LIVE[where.slice('live '.length)]?.note === name.slice(4)))
    .filter(({ where, name }) => {
      const [ratchet, ...key] = where.split(' ');
      return !(ratchet in OPEN_FIELD && partiallyOpen(OPEN_FIELD[ratchet as keyof typeof OPEN_FIELD], name.slice(4), key.join(' '), tbl));
    })
    .flatMap(({ where, name }) => (open.has(name.slice(4)) || LIVE_ONLY[name.slice(4)] !== undefined ? [] : [`${where}: ${name} is no open note of calibration.json`]));
}

const named: readonly { where: string; name: string }[] = [
  ...Object.entries(KNOWN).flatMap(([k, v]) => (v.as === undefined ? [] : [{ where: `static ${k}`, name: v.as as string }])),
  ...Object.entries(LIVE_KNOWN).map(([k, v]) => ({ where: `live ${k}`, name: v.note })),
  ...[...table.notes, ...table.excluded]
    .filter((e) => !NOT_ON_THIS_BRANCH.includes(e.note))
    .map((e) => ({ where: `calibration.json ${'n' in e ? `#${e.n}` : 'excluded'}`, name: `bug:${e.note}` })),
];

const residualNotes = new Map(table.notes.filter((e) => e.status.startsWith('residual:')).map((e) => [e.n, e.status]));

function adrResiduals(adr: string): Set<number> | undefined {
  const file = readdirSync(`${ROOT}docs/adr`).find((f) => f.startsWith(`${adr}-`));
  if (file === undefined) return undefined;
  const text = readFileSync(`${ROOT}docs/adr/${file}`, 'utf8');
  const section = /^## Residuals accepted\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? '';
  return new Set([...section.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1])));
}

function residualProblem(name: string): string | undefined {
  if ([...residualNotes.values()].includes(name)) return undefined;
  const m = /^residual:ADR (\d{4}) residual (\d+) — \S.*?(?: \(calibration\.json #(\w+)\))?$/.exec(name);
  if (m === null) return 'neither a calibration.json residual status nor `ADR <nnnn> residual <k> — <what>`';
  const [, adr, k, n] = m;
  const residuals = adrResiduals(adr);
  if (residuals === undefined) return `no docs/adr/${adr}-*.md`;
  if (!residuals.has(Number(k))) return `ADR ${adr} lists no residual ${k}`;
  if (n !== undefined && !residualNotes.has(n)) return `calibration.json #${n} is no residual note`;
  return undefined;
}

describe('every note a lab ratchet names is filed', () => {
  it('a `bug:` names a file of docs/bugs; a `residual:` a decision recorded (calibration.json, an ADR\'s residuals); nothing else', () => {
    const bad = named.flatMap(({ where, name }) => {
      if (name.startsWith('bug:')) return existsSync(`${ROOT}docs/bugs/${name.slice(4)}`) ? [] : [`${where}: no docs/bugs/${name.slice(4)}`];
      if (!name.startsWith('residual:')) return [`${where}: ${name}: neither bug: nor residual:`];
      const problem = residualProblem(name);
      return problem === undefined ? [] : [`${where}: ${name}: ${problem}`];
    });
    expect(bad).toEqual([]);
  });

  it('the residual forms: what is recognised and what is not', () => {
    for (const ok of ['residual:accepted (round 13: the FAB host layer is a cover)', 'residual:ADR 0018 residual 9 — an in-window overlay idb or a reading-order run does not show is not seen', 'residual:ADR 0013 residual 1 — a note recording the same residual (calibration.json #24)', 'residual:ADR 0018 residual 6 — anything'])
      expect(residualProblem(ok), ok).toBeUndefined();
    for (const bad of ['residual:accepted (round 13)', 'residual:ADR 0018 residual 99 — no such', 'residual:ADR 9999 residual 1 — no such ADR', 'residual:ADR 0018 residual 9 — x (calibration.json #1)', 'residual:ADR 0018 residual 9', 'residual:'])
      expect(residualProblem(bad), bad).toBeDefined();
  });
});

describe('calibration.json ↔ the KNOWN rows', () => {
  it('each row a partial calibration leaves open (`open`) is a static KNOWN row filed as that note, none of the rows it calibrates, on a note with a `partial`', () => {
    const bad = table.notes.flatMap((e) =>
      (e.open ?? []).flatMap((k) => [
        ...(e.status === 'calibrate' && e.partial !== undefined ? [] : [`#${e.n}: \`open\` without a partial calibration`]),
        ...(KNOWN[k] === undefined ? [`#${e.n}: ${k} is no KNOWN row`] : KNOWN[k].as === `bug:${e.note}` ? [] : [`#${e.n}: ${k} is filed as ${KNOWN[k].as ?? 'nothing'}`]),
        ...((e.checks ?? []).includes(k) ? [`#${e.n}: ${k} is one of the rows it calibrates`] : []),
      ]),
    );
    expect(bad).toEqual([]);
    expect(table.notes.find((e) => e.n === 'L1')?.open).toBeUndefined();
  });

  it('each live entry a partial calibration leaves open (`openLive`) is a live KNOWN entry filed as that note, on a note with a `partial`', () => {
    const bad = table.notes.flatMap((e) =>
      (e.openLive ?? []).flatMap((k) => [
        ...(e.status === 'calibrate' && e.partial !== undefined ? [] : [`#${e.n}: \`openLive\` without a partial calibration`]),
        ...(LIVE_KNOWN[k] === undefined ? [`#${e.n}: ${k} is no live KNOWN entry`] : LIVE_KNOWN[k].note === `bug:${e.note}` ? [] : [`#${e.n}: ${k} is filed as ${LIVE_KNOWN[k].note}`]),
      ]),
    );
    expect(bad).toEqual([]);
  });

  it('a live entry filed as a partially calibrated note that its `openLive` does not list is misfiled — keyed by case, not by note', () => {
    const ten = table.notes.find((e) => e.n === '10')!;
    expect(ten.openLive).toBeUndefined();
    for (const where of ['live android uiautomator turn:scroll-collapsing.A', 'live android uiautomator scroll:scroll-collapsing.A', 'live ios wda turn:scroll-collapsing.A'])
      expect(misfiled([{ where, name: `bug:${ten.note}` }]), where).toHaveLength(1);
    const listing: Calibration = { ...table, notes: table.notes.map((e) => (e.n === '10' ? { ...e, openLive: ['android uiautomator turn:scroll-collapsing.A'] } : e)) };
    expect(misfiled([{ where: 'live android uiautomator turn:scroll-collapsing.A', name: `bug:${ten.note}` }], listing)).toEqual([]);
    expect(misfiled([{ where: 'live android uiautomator scroll:scroll-collapsing.A', name: `bug:${ten.note}` }], listing)).toHaveLength(1);
    expect(misfiled([{ where: 'live ios wda turn:scroll-collapsing.A', name: `bug:${ten.note}` }], listing)).toHaveLength(1);
    const { partial: _, ...whole } = listing.notes.find((e) => e.n === '10')!;
    const unpartial: Calibration = { ...listing, notes: listing.notes.map((e) => (e.n === '10' ? whole : e)) };
    expect(misfiled([{ where: 'live android uiautomator turn:scroll-collapsing.A', name: `bug:${ten.note}` }], unpartial)).toHaveLength(1);
  });

  it('a row filed as a partially calibrated note that its `open` does not list is misfiled — fab.xml\'s L and K refiled as #2 or as L1', () => {
    const noteOf = (n: string) => table.notes.find((e) => e.n === n)!.note;
    const refiled = [
      { where: 'static android-averi_lab-api33/fab.xml L tap', name: `bug:${noteOf('2')}` },
      { where: 'static android-averi_lab-api33/fab.xml K tap', name: `bug:${noteOf('L1')}` },
    ];
    expect(misfiled(refiled)).toHaveLength(2);
    expect(misfiled([{ where: 'static android-averi_lab-api33/form-picker.xml name tap', name: `bug:${noteOf('L1')}` }])).toHaveLength(1);
    const leaving: Calibration = { ...table, notes: table.notes.map((e) => (e.n === 'L1' ? { ...e, open: ['android-averi_lab-api33/form-picker.xml name tap'] } : e)) };
    expect(misfiled([{ where: 'static android-averi_lab-api33/form-picker.xml name tap', name: `bug:${noteOf('L1')}` }], leaving)).toEqual([]);
    expect(misfiled([{ where: 'static android-averi_lab-api33/form-picker.xml country tap', name: `bug:${noteOf('L1')}` }], leaving)).toHaveLength(1);
    const crossed: Calibration = { ...table, notes: table.notes.map((e) => (e.n === 'L1' ? { ...e, openLive: ['android-averi_lab-api33/form-picker.xml name tap'] } : e)) };
    expect(misfiled([{ where: 'static android-averi_lab-api33/form-picker.xml name tap', name: `bug:${noteOf('L1')}` }], crossed)).toHaveLength(1);
  });

  it('the notes calibration.json lists that this branch has not got: exactly NOT_ON_THIS_BRANCH, none open', () => {
    const listed = [...table.notes, ...table.excluded];
    expect(listed.map((e) => e.note).filter((f) => !existsSync(`${ROOT}docs/bugs/${f}`)).sort()).toEqual([...NOT_ON_THIS_BRANCH].sort());
    expect(table.notes.filter((e) => NOT_ON_THIS_BRANCH.includes(e.note) && expected(e) === 'OPEN-RED').map((e) => e.n)).toEqual([]);
  });

  it('every note expected OPEN-RED has rows, each a static KNOWN row filed as that note', () => {
    const open = table.notes.filter((e) => expected(e) === 'OPEN-RED');
    // Empty while no note is open: add a reopened note here, which arms the check below.
    expect(open.map((e) => e.n)).toEqual([]);
    const bad = open.flatMap((e) => {
      if ((e.checks ?? []).length === 0) return [`#${e.n}: no rows`];
      return e.checks!.flatMap((k) => {
        const row = KNOWN[k];
        if (row === undefined) return [`#${e.n}: ${k} is no KNOWN row`];
        return row.as === `bug:${e.note}` ? [] : [`#${e.n}: ${k} is filed as ${row.as ?? 'nothing'}`];
      });
    });
    expect(bad).toEqual([]);
  });

  it('every `bug:` a KNOWN row (static or live) is filed as is an open note of calibration.json, or live-only and excluded there, or a live entry awaiting its live record, or a static row or live entry a partial calibration leaves open', () => {
    expect(misfiled(named)).toEqual([]);
  });

  it('each live case awaiting its live record is a live KNOWN entry filed as its note, a note calibrated in calibration.json — no static row, no stale exemption', () => {
    const calibrated = new Set(table.notes.filter((e) => e.status === 'calibrate').map((e) => e.note));
    const statics = new Set(Object.values(KNOWN).map((v) => v.as));
    const bad = Object.entries(AWAITING_LIVE).flatMap(([key, { note }]) => [
      ...(LIVE_KNOWN[key] === undefined ? [`${key}: no live KNOWN entry — strike the exemption off`] : []),
      ...(LIVE_KNOWN[key] !== undefined && LIVE_KNOWN[key].note !== `bug:${note}` ? [`${key}: filed as ${LIVE_KNOWN[key].note}, not ${note}`] : []),
      ...(calibrated.has(note) ? [] : [`${key}: ${note} is not calibrated in calibration.json`]),
      ...(statics.has(`bug:${note}`) ? [`${key}: a static row files ${note} — the replay still reads it red`] : []),
    ]);
    expect(bad).toEqual([]);
  });

  it('each live-only exemption is excluded from calibration.json and filed by a live KNOWN entry — no static row, no stale exemption', () => {
    const excluded = new Set(table.excluded.map((e) => e.note));
    const live = new Set(Object.values(LIVE_KNOWN).map((e) => e.note));
    const statics = new Set(Object.values(KNOWN).map((v) => v.as));
    const bad = Object.keys(LIVE_ONLY).flatMap((f) => [
      ...(excluded.has(f) ? [] : [`${f}: not excluded in calibration.json`]),
      ...(live.has(`bug:${f}`) ? [] : [`${f}: no live KNOWN entry files it`]),
      ...(statics.has(`bug:${f}`) ? [`${f}: a static row files it — a replayed row calibrates it`] : []),
    ]);
    expect(bad).toEqual([]);
  });
});
