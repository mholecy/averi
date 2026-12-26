import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_URL } from '../../src/mcp/tools.js';
import { listedSurface, type ListToolsResult } from '../helpers/listed-tools.js';

/**
 * UTF-8 bytes. This number is not raised: a description grows only by trimming another clause or moving detail to
 * skill/references/tools.md (ADR 0049).
 */
const BUDGET_BYTES = 30_045;

const HEADROOM_MAX = 0.05;

/** Claude Code cuts an MCP server's instructions and each tool description at 4096 characters by default. */
const CLIENT_CUT_CHARS = 4096;

let listed: { instructions: string; tools: ListToolsResult };
let close: () => Promise<void>;

beforeAll(async () => {
  const surface = await listedSurface();
  listed = { instructions: surface.instructions, tools: surface.result };
  close = surface.close;
});
afterAll(async () => close());

describe('the tool surface an agent loads every session', () => {
  it(`instructions + tools/list stay within ${BUDGET_BYTES} bytes`, () => {
    const bytes = Buffer.byteLength(listed.instructions) + Buffer.byteLength(JSON.stringify(listed.tools));
    expect(bytes).toBeLessThanOrEqual(BUDGET_BYTES);
  });

  it(`BUDGET_BYTES leaves no more than ${HEADROOM_MAX * 100} % room: a trim lowers it`, () => {
    const bytes = Buffer.byteLength(listed.instructions) + Buffer.byteLength(JSON.stringify(listed.tools));
    expect(bytes, `lower BUDGET_BYTES to about ${Math.ceil(bytes * 1.03)} (ADR 0049)`).toBeGreaterThanOrEqual(Math.floor(BUDGET_BYTES * (1 - HEADROOM_MAX)));
  });

  it(`the instructions and every description fit Claude Code's default cut (${CLIENT_CUT_CHARS} characters)`, () => {
    expect(listed.instructions.length).toBeLessThanOrEqual(CLIENT_CUT_CHARS);
    for (const tool of listed.tools.tools) expect((tool.description ?? '').length, tool.name).toBeLessThanOrEqual(CLIENT_CUT_CHARS);
  });

  it("the instructions point at the full reference at this release's tag, in the repository package.json names", () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { repository: { url: string } };
    expect(pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')).toBe(REPOSITORY_URL);
    expect(listed.instructions).toContain(`${REPOSITORY_URL}/blob/v0.0.0-test/skill/references/tools.md`);
  });
});
