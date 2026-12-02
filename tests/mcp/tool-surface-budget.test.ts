import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_URL } from '../../src/mcp/tools.js';
import { listedSurface, type ListToolsResult } from '../helpers/listed-tools.js';

/**
 * What every agent session pays before its first call: the server's `instructions` (initialize) plus the whole
 * `tools/list` result, as JSON. A budget, so the surface cannot regrow silently: a description that needs more room
 * moves its detail to skill/references/tools.md, or raises this number deliberately. Bytes are UTF-8 (an em dash is
 * three); tokens are roughly bytes / 4. Raised from 31,000 (30,999 used) to 31,500 for scroll_until's `within` (D78:
 * 460 bytes — its schema, a string or a rect, and its one-sentence description). Raised to 31,750 (31,712 used) for
 * launch_app's A41d sentence, an owner decision (2026-11-13): the first launch brings WebDriverAgent up first, and
 * under wda its failure fails the launch (~215 bytes; the surface had 3 bytes left). Raised to 31,786 (31,786 used) for
 * ui_snapshot's third bare reading, A124, a coordinator decision (2026-12-02): "or a presented layer listed alone (close
 * it)" — a bare read of a sheet or dialog that lists nothing of its own is a rendered screen no wait changes (43 bytes;
 * the surface had 7 left). Raised to 31,845 (31,845 used) for launch_app.intent's `mimeType` and `categories`, A130, a
 * coordinator decision (2026-12-02): "MIME type (-t)" and "One -c each", so tests/docs/tools-arguments.test.ts holds
 * their skill/references/tools.md lines as it holds the other described arguments' (59 bytes; the surface had 0 left).
 * Raised to 31,873 (31,873 used) for swipe.durationMs, A134, a coordinator decision (2026-12-02): "Default 300", the
 * only argument tools.md listed that its schema left undescribed, so that pin holds its line too (28 bytes; the surface
 * had 0 left). The others no schema describes — launch_app.clearState, terminate_app.appId, open_deep_link.url, swipe's
 * coordinates, type_text.text, press_key.key — stay undescribed and unlisted: their tools' descriptions and names say them.
 */
const BUDGET_BYTES = 31_873;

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
