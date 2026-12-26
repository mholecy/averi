import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readScopeFile } from '../../scripts/mutation/group.mjs';

const ledger = readFileSync(new URL('../../docs/mutation-ledger.md', import.meta.url), 'utf8');
const headings = [...ledger.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

describe('docs/mutation-ledger.md — one section per scope.json module (A98)', () => {
  it('its `## <module>` headings are scope.json\'s keys, each once', () => {
    expect(new Set(headings).size).toBe(headings.length);
    expect([...headings].sort()).toEqual(Object.keys(readScopeFile()).sort());
  });
});
