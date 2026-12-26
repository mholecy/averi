import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { TOOLS, type RecordingResult, type ToolName } from './differential.js';

/** What run.ts compares: a run that compared nothing, or not all it was asked to, would read as "no difference". */

export function selectTrees<R extends { id: string }>(corpus: readonly R[], only: string | undefined): R[] {
  if (corpus.length === 0) throw new Error('differential: the corpus holds no tree');
  if (only === undefined) return [...corpus];
  const wanted = new RegExp(only);
  const selected = corpus.filter((r) => wanted.test(r.id));
  if (selected.length === 0) throw new Error(`differential --only: ${wanted} matches none of the ${corpus.length} trees of the corpus`);
  return selected;
}

export function parseTools(value: string | undefined): Set<ToolName> | undefined {
  if (value === undefined) return undefined;
  const names = value.split(',');
  const unknown = names.filter((n) => !(TOOLS as ReadonlySet<string>).has(n));
  if (unknown.length > 0) throw new Error(`differential --tools: ${unknown.map((n) => n || '""').join(', ')} is none of ${[...TOOLS].join(', ')}`);
  return new Set(names as ToolName[]);
}

export function parseCap(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`differential --cap: ${JSON.stringify(value)} is no whole number`);
  return Number(value);
}

/** mkdir is atomic: of the shards that try one name exactly one succeeds. */
export async function claim(out: string, k: number): Promise<boolean> {
  try {
    await mkdir(join(out, 'claims', String(k)), { recursive: false });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

export function refusePartial(selected: readonly string[], compared: readonly string[]): void {
  const [asked, done] = [new Set(selected), new Set(compared)];
  const missing = selected.filter((id) => !done.has(id));
  if (missing.length > 0) throw new Error(`differential: ${missing.length} of ${selected.length} selected trees not compared: ${missing.join(', ')}`);
  const strange = compared.filter((id) => !asked.has(id));
  if (strange.length > 0) throw new Error(`differential: compared but not selected: ${strange.join(', ')}`);
  const twice = compared.filter((id, i) => compared.indexOf(id) !== i);
  if (twice.length > 0) throw new Error(`differential: compared twice: ${twice.join(', ')}`);
}

export function unreadLine(results: readonly Pick<RecordingResult, 'recording' | 'unread'>[]): string | undefined {
  const unread = results.filter((r) => r.unread === true).map((r) => r.recording);
  if (unread.length === 0) return undefined;
  return `WARNING: ${unread.length} tree${unread.length === 1 ? '' : 's'} neither side could read (ui_snapshot failed on both), so no element of them was compared: ${unread.join(', ')}`;
}

export function uncalledLine(asked: ReadonlySet<ToolName> | undefined, called: Iterable<string>): string | undefined {
  const made = new Set(called);
  const uncalled = [...(asked ?? [])].filter((t) => !made.has(t));
  return uncalled.length === 0 ? undefined : `WARNING: --tools ${uncalled.join(', ')}: no call made on the selected trees, so nothing was compared for it`;
}
