import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../../src/mcp/registry.js';
import { createAveriServer } from '../../src/mcp/tools.js';

/**
 * The full reference's argument lines (skill/references/tools.md, each tool's "Arguments:" block and its "Shared
 * arguments") held to the schemas the server lists: a line opens with what the schema says of its argument, so a
 * description reworded, a default changed (DEFAULT_MAX_SWIPES and the like, which the descriptions interpolate) or an
 * argument added, renamed or removed fails here, naming the tool and the argument, instead of leaving the reference
 * behind. A line may go on past the schema's words with what the reference adds. The schemas are read as an agent
 * reads them, through tools/list, with every constant real — tests/mcp/tool-descriptions.test.ts mocks the owners'
 * constants, so this pin lives apart from it.
 *
 * What a line must open with: the argument's description, then " (default N)" when the schema applies a default the
 * description does not state, and without the description's own pointer into this file ("More: references/tools.md#…",
 * which here would point at itself). `platform` is said once in the server's instructions and listed nowhere; an
 * argument the schema does not describe may be listed with the reference's own words, or not at all.
 */

interface Property {
  description?: string;
  default?: unknown;
}

const SHARED = 'Shared arguments';
const SHARED_ARGUMENTS: ReadonlySet<string> = new Set(['configPath', 'environment']);
const UNLISTED: ReadonlySet<string> = new Set(['platform']);

let schemas: Map<string, Record<string, Property>>;
let close: () => Promise<void>;

beforeAll(async () => {
  const untouched = (): never => {
    throw new Error('test harness: listing tools touches no device');
  };
  const registry = new AdapterRegistry({ factory: untouched, discovery: { list: untouched, check: untouched } });
  const server = createAveriServer({ registry, version: '0.0.0-test' });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-arguments-test', version: '0' });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  schemas = new Map(tools.map((t) => [t.name, (t.inputSchema.properties ?? {}) as Record<string, Property>]));
  close = async () => {
    await client.close();
    await server.close();
  };
});
afterAll(async () => close());

const TOOLS_MD = readFileSync(new URL('../../skill/references/tools.md', import.meta.url), 'utf8');

/** Every `## ` heading's text: a tool's is its backticked name. */
const HEADINGS = [...TOOLS_MD.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

/**
 * The argument lines (`` - `name`: text ``) under one heading: for a tool, those after its "Arguments:" line; for the
 * shared ones, the section's. Undefined when the section, or a tool's "Arguments:" line, is not there.
 */
const argumentLines = (heading: string): Map<string, string> | undefined => {
  const start = TOOLS_MD.indexOf(`\n## ${heading}\n`);
  if (start < 0) return undefined;
  const end = TOOLS_MD.indexOf('\n## ', start + 1);
  const section = TOOLS_MD.slice(start, end < 0 ? undefined : end);
  const at = heading === SHARED ? 0 : section.indexOf('\nArguments:\n');
  if (at < 0) return undefined;
  return new Map([...section.slice(at).matchAll(/^- `([A-Za-z]+)`: (.*)$/gm)].map((m) => [m[1], m[2]]));
};

/** What the reference's line on an argument must open with (above), or undefined for one the schema does not describe. */
const schemaWords = (property: Property): string | undefined => {
  if (property.description === undefined) return undefined;
  const own = property.description.replace(/\s*More: references\/tools\.md#[a-z_]+\.$/, '');
  if (property.default === undefined || own.toLowerCase().includes(`default ${String(property.default)}`)) return own;
  return `${own} (default ${String(property.default)})`;
};

/** The line says the schema's words, and anything after them starts a new clause rather than running on into a word. */
const opensWith = (line: string, words: string): boolean =>
  line === words || (line.startsWith(words) && /^\W/.test(line.slice(words.length)));

describe("tools.md's argument lines say what the schemas say", () => {
  it('every argument a schema describes is listed, its line opening with the schema\'s words', () => {
    const drift: string[] = [];
    for (const [tool, properties] of schemas) {
      for (const [name, property] of Object.entries(properties)) {
        const words = schemaWords(property);
        if (words === undefined || UNLISTED.has(name)) continue;
        const heading = SHARED_ARGUMENTS.has(name) ? SHARED : `\`${tool}\``;
        const block = argumentLines(heading);
        const line = block?.get(name);
        const where = heading === SHARED ? `shared ${name}` : `${tool}.${name}`;
        if (block === undefined) drift.push(`${where}: tools.md has no "${heading}" arguments; the schema says "${words}"`);
        else if (line === undefined) drift.push(`${where}: not listed under "${heading}"; the schema says "${words}"`);
        else if (!opensWith(line, words)) drift.push(`${where}: tools.md says "${line}"; the schema says "${words}"`);
      }
    }
    expect([...new Set(drift)]).toEqual([]);
  });

  it('every argument line names an argument its tool takes', () => {
    const stray: string[] = [];
    for (const heading of HEADINGS) {
      const tool = /^`([a-z_]+)`$/.exec(heading)?.[1];
      if (tool === undefined && heading !== SHARED) continue;
      const takes =
        tool === undefined
          ? (name: string) => SHARED_ARGUMENTS.has(name) && [...schemas.values()].some((p) => name in p)
          : (name: string) => name in (schemas.get(tool) ?? {});
      for (const name of argumentLines(heading)?.keys() ?? []) {
        if (!takes(name)) stray.push(`${tool ?? SHARED}.${name}: listed in tools.md, but no such argument is in the schema`);
      }
    }
    expect(stray).toEqual([]);
  });
});
