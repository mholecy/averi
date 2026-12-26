import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A raw capture is the payload as read off the device; a normalized one is the tree ui_snapshot printed, so no parser
 * is exercised on it. Screens are in the tree's units: points on iOS, pixels on Android.
 */

export type Platform = 'ios' | 'android';
export type SourceKind = 'wda' | 'idb' | 'uiautomator';
export type Form = 'raw' | 'normalized';
export interface Screen {
  width: number;
  height: number;
}

export interface CaptureEntry {
  file: string;
  source: SourceKind;
  form: Form;
  app?: string;
  screen?: Screen;
  note?: string;
  screenshot?: string;
  truth?: string;
}

export interface RunManifest {
  platform: Platform;
  app?: string;
  screen?: Screen;
  device?: string;
  note?: string;
  captures: CaptureEntry[];
  /** Cells whose last capture attempt threw: a capture of one in `captures` is an earlier one. */
  failed?: CellFailure[];
}

export interface CellFailure {
  cell: string;
  reason: string;
}

export interface Recording {
  id: string;
  run: string;
  file: string;
  platform: Platform;
  source: SourceKind;
  form: Form;
  app?: string;
  screen?: Screen;
  note?: string;
  payload: string;
  screenshot?: string;
  truth?: string;
}

const KINDS: Record<Platform, readonly SourceKind[]> = { ios: ['wda', 'idb'], android: ['uiautomator'] };

/** Strict: a corpus that silently loses trees would report fewer diffs, which reads as "no change". */
export async function loadCorpus(dir: string): Promise<Recording[]> {
  const out: Recording[] = [];
  for (const { run, manifest } of await readManifests(dir)) {
    const runDir = join(dir, run);
    if (!Object.hasOwn(KINDS, manifest.platform)) {
      throw new Error(`corpus run ${run}: platform ${JSON.stringify(manifest.platform)} is not one of ${Object.keys(KINDS).join(', ')}`);
    }
    for (const c of manifest.captures) {
      const id = `${run}/${c.file}`;
      if (c.form !== 'raw' && c.form !== 'normalized') {
        throw new Error(`corpus capture ${id}: form ${JSON.stringify(c.form)} is not raw or normalized`);
      }
      if (!KINDS[manifest.platform]?.includes(c.source)) {
        throw new Error(`corpus capture ${id}: source ${c.source} is not one the ${manifest.platform} adapter reads (${KINDS[manifest.platform]?.join(', ')})`);
      }
      let payload: string;
      try {
        payload = await readFile(join(runDir, c.file), 'utf8');
      } catch (e) {
        throw new Error(`corpus capture ${id}: ${(e as Error).message}`, { cause: e });
      }
      for (const extra of [c.screenshot, c.truth]) {
        if (extra !== undefined && !(await stat(join(runDir, extra)).catch(() => undefined))?.isFile()) {
          throw new Error(`corpus capture ${id}: ${extra} is missing`);
        }
      }
      const app = c.app ?? manifest.app;
      const screen = c.screen ?? manifest.screen;
      out.push({
        id,
        run,
        file: c.file,
        platform: manifest.platform,
        source: c.source,
        form: c.form,
        ...(app !== undefined && { app }),
        ...(screen !== undefined && { screen }),
        ...(c.note !== undefined && { note: c.note }),
        payload,
        ...(c.screenshot !== undefined && { screenshot: join(runDir, c.screenshot) }),
        ...(c.truth !== undefined && { truth: join(runDir, c.truth) }),
      });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function runLines(dir: string, ids: readonly string[]): Promise<string[]> {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const run = id.slice(0, id.indexOf('/'));
    counts.set(run, (counts.get(run) ?? 0) + 1);
  }
  const lines: string[] = [];
  for (const [run, n] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const { device, note } = await readManifest(dir, run);
    const says = [device, note].filter((s) => s !== undefined && s !== '').join(' — ');
    lines.push(`- ${run}: ${n} trees${says === '' ? '' : ` — ${says}`}`);
  }
  return lines;
}

export async function failedCaptureLines(dir: string): Promise<string[]> {
  const lines: string[] = [];
  for (const { run, manifest: { failed = [] } } of await readManifests(dir)) {
    if (failed.length > 0) lines.push(`golden: corpus run ${run} holds no capture from its last attempt at ${failed.length} cell${failed.length === 1 ? '' : 's'} (manifest.json \`failed\`): ${failed.map((f) => `${f.cell}: ${f.reason}`).join('; ')}`);
  }
  return lines;
}

async function readManifest(dir: string, run: string): Promise<RunManifest> {
  try {
    return JSON.parse(await readFile(join(dir, run, 'manifest.json'), 'utf8')) as RunManifest;
  } catch (e) {
    throw new Error(`corpus run ${run}: no readable manifest.json (${(e as Error).message})`, { cause: e });
  }
}

async function readManifests(dir: string): Promise<{ run: string; manifest: RunManifest }[]> {
  const runs: { run: string; manifest: RunManifest }[] = [];
  for (const run of (await readdir(dir)).sort()) {
    if (!(await stat(join(dir, run))).isDirectory()) continue;
    runs.push({ run, manifest: await readManifest(dir, run) });
  }
  return runs;
}
