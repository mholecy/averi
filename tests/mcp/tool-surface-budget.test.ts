import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_URL } from '../../src/mcp/tools.js';
import { listedSurface, type ListToolsResult } from '../helpers/listed-tools.js';

/**
 * What every agent session pays before its first call: the server's `instructions` (initialize) plus the whole
 * `tools/list` result, as JSON. Bytes are UTF-8 (an em dash is three); tokens are roughly bytes / 4.
 *
 * The rule (ADR 0049): this number is not raised. A description, or a schema's words, grows only by trimming another
 * clause or by moving detail to skill/references/tools.md — what an agent needs only once a reply has told it something
 * went wrong, edge-case wording, per-platform mechanics — while each description keeps what an agent needs to choose
 * the tool and call it right the first time, and the rules tests/mcp/tool-descriptions.test.ts pins. The room left
 * under this number, about 3 % when it was set, is for a change in flight, not a target to fill. A trim that leaves
 * more than HEADROOM_MAX of it fails until this number comes down with it, so room freed is not room to spend later.
 *
 * The arguments no schema describes — launch_app.clearState, terminate_app.appId, open_deep_link.url, swipe's
 * coordinates, type_text.text, press_key.key — stay undescribed and unlisted: their tools' descriptions and names say
 * them.
 */
const BUDGET_BYTES = 30_045;

/** The most room a trim may leave under BUDGET_BYTES before the number must come down: 5 %. */
const HEADROOM_MAX = 0.05;

/**
 * Claude Code cuts an MCP server's instructions and each tool description past CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH
 * characters, 4096 by default: the tail of a longer one — where a rule may sit — never reaches the agent.
 */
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
