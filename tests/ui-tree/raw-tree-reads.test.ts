import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// A new raw read goes through ui-tree/read-tree.ts, or is added here with the reason it may read raw. The count is
// textual: an aliased or destructured read slips by.
const ALLOWED_RAW_READS: Record<string, { calls: number; why: string }> = {
  'src/flow/unhurried.ts': { calls: 1, why: 'the adapter wrapped: it passes a read on, whoever asked decides about its failure' },
  'src/interact/keyboard-in-tree.ts': { calls: 1, why: "dismiss's first look: nothing moved yet, any failure throws as it came" },
  'src/mcp/tools.ts': { calls: 1, why: 'the one-shot ui_tree tool: any failure is the answer' },
};

const SRC = join(import.meta.dirname, '../../src');
const SEAM = 'src/ui-tree/read-tree.ts';

function rawReadsBySourceFile(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const file = relative(join(SRC, '..'), join(entry.parentPath, entry.name));
    if (file.startsWith('src/adapters/') || file === SEAM) continue;
    const calls = readFileSync(join(entry.parentPath, entry.name), 'utf8').match(/\.uiTree\(/g)?.length ?? 0;
    if (calls > 0) found[file] = calls;
  }
  return found;
}

describe('raw tree reads outside the read seam', () => {
  it('are only the allowlisted ones', () => {
    const allowed = Object.fromEntries(Object.entries(ALLOWED_RAW_READS).map(([file, { calls }]) => [file, calls]));
    expect(rawReadsBySourceFile()).toEqual(allowed);
  });
});
