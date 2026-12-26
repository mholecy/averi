import { SCREENSHOT_LABELS, type OverallStalls, type ScenarioStalls, type Spread, type StallCounts, type Summary } from './stats.js';

export function fmtMs(x: number): string {
  return Math.round(x).toString();
}

export function fmtSpread(s: Spread | undefined): string {
  return s === undefined ? '—' : `${fmtMs(s.median)} [${fmtMs(s.min)}–${fmtMs(s.max)}]`;
}

const med = (s: Spread | undefined) => (s === undefined ? '—' : fmtMs(s.median));

export function stallLine(o: StallCounts, thresholdMs: number, label: string): string {
  return [
    `${label}: ${o.stalls} stalls (> ${thresholdMs} ms) in ${o.screenshots} calls` +
      (o.failed > 0 ? ` (${o.failed} failed, not timed)` : '') +
      `, ${o.screenshots > o.failed ? ((100 * o.stalls) / (o.screenshots - o.failed)).toFixed(1) : '—'} %`,
    ...(o.okMs ? [`ok calls ${fmtSpread(o.okMs)} ms`] : []),
    ...(o.stallMs ? [`stalls ${fmtSpread(o.stallMs)} ms`] : []),
  ].join(' · ');
}

export function stallLines(o: OverallStalls): string[] {
  const lines = SCREENSHOT_LABELS.flatMap((label) => {
    const counts = o.byLabel[label];
    return counts === undefined ? [] : [stallLine(counts, o.thresholdMs, label)];
  });
  return lines.length > 0 ? lines : [`${SCREENSHOT_LABELS.join(' / ')}: none taken`];
}

export function stallCells(s: ScenarioStalls): [string, string] {
  return [`${s.screenshots}/${s.stalls}`, s.stallFreeWallMs === undefined ? '—' : `${fmtMs(s.stallFreeWallMs.median)} (${s.stallFreeRuns})`];
}

export function reportTable(reports: readonly { id: string; summary: Summary; stalls: ScenarioStalls }[], stalls: OverallStalls): string[] {
  const shots = stalls.screenshots > 0;
  const head = ['scenario', 'ok/runs', 'wall ms med [min–max]', 'dev calls', 'dev ms', 'dev busy', 'slept ms', 'sleeps', 'host ms', 'cpu ms', 'unacc ms', ...(shots ? ['shots/stalls', 'stall-free wall med (runs)'] : [])];
  const rows = reports.map((r) => {
    const s = r.summary;
    const other = Object.entries(s.statuses).filter(([k]) => k !== 'ok').map(([k, n]) => ` ${n} ${k}`).join('');
    return [r.id, `${s.statuses.ok ?? 0}/${s.runs}${other}`, fmtSpread(s.wallMs), med(s.deviceCalls), med(s.deviceMs), med(s.deviceBusyMs), med(s.sleptMs), med(s.sleeps), med(s.hostMs), med(s.cpuMs), med(s.unaccountedMs), ...(shots ? stallCells(r.stalls) : [])];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  return [line(head), ...rows.map(line), ...(shots ? stallLines(stalls) : [])];
}
