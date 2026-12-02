import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listedSurface, propertiesOf, type ListedProperty } from '../helpers/listed-tools.js';
import { referenceSection, TOOLS_MD } from '../helpers/tools-reference.js';

/**
 * The full reference's argument lines (skill/references/tools.md, each tool's "Arguments:" block and its "Shared
 * arguments") held to the schemas the server lists: a line opens with what the schema says of its argument, so a
 * description reworded, a default changed (interact/scroll.ts#DEFAULT_MAX_SWIPES and the like, which the descriptions
 * interpolate) or an argument added, renamed or removed — a top-level one, or one inside an object argument (launch_app's
 * intent), listed as a bullet indented under its parent — fails here, naming the tool and the argument, instead of
 * leaving the reference behind. A line may go on past the schema's words with what the reference adds. The schemas are
 * read as an agent reads them, through tools/list, with every constant real — tests/mcp/tool-descriptions.test.ts mocks
 * the owners' constants, so this pin lives apart from it.
 *
 * What a line must open with: the argument's description, then " (default N)" when the schema applies a default the
 * description does not state, and without the description's own pointer into this file ("More: references/tools.md#…",
 * which here would point at itself). `platform` is said once in the server's instructions and listed nowhere;
 * configPath and environment only under "Shared arguments". An argument the schema does not describe may go unlisted:
 * listed, nothing would hold its line, so it fails unless named in LISTED_UNDESCRIBED. Every bullet in a tool's section
 * that reads like an argument line must be one this test reads — in the "Arguments:" block, its name parsed, listed
 * once — so no line escapes the pin.
 */

const SHARED = 'Shared arguments';
const SHARED_ARGUMENTS: ReadonlySet<string> = new Set(['configPath', 'environment']);
const UNLISTED: ReadonlySet<string> = new Set(['platform']);
/**
 * Arguments tools.md lists though their schema does not describe them, each as its tool's name, a dot and its path:
 * nothing holds these lines. Describing one in the schema costs surface bytes
 * (tests/mcp/tool-surface-budget.test.ts#BUDGET_BYTES) and takes it off this list; a name here that is not such an
 * argument fails.
 */
const LISTED_UNDESCRIBED: ReadonlySet<string> = new Set(['swipe.durationMs']);

/** Each tool's arguments by path: a top-level name, or `parent.name` for one inside an object argument. */
let schemas: Map<string, Map<string, ListedProperty>>;
let close: () => Promise<void>;

const flatten = (properties: Record<string, ListedProperty>, prefix = ''): [string, ListedProperty][] =>
  Object.entries(properties).flatMap(([name, property]) => [
    [`${prefix}${name}`, property] as [string, ListedProperty],
    ...flatten(property.properties ?? {}, `${prefix}${name}.`),
  ]);

beforeAll(async () => {
  const surface = await listedSurface();
  schemas = new Map([...surface.tools].map(([name, tool]) => [name, new Map(flatten(propertiesOf(tool)))]));
  close = surface.close;
});
afterAll(async () => close());

/** Every `## ` heading's text: a tool's is its backticked name. */
const HEADINGS = [...TOOLS_MD.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

/** A bullet that reads like an argument line: a backticked word and a colon, at any indent. */
const ARGUMENT_LIKE = /^\s*- `[^`]*`:/;
/** An argument line: a name at the top level, or indented two spaces under the line above it (its object argument). */
const ARGUMENT_LINE = /^( {0,2})- `([A-Za-z0-9_]+)`: (.*)$/;

interface ArgumentLine {
  path: string;
  text: string;
}

/**
 * The argument lines under one heading — for a tool, those after its "Arguments:" line; for the shared ones, the
 * section's — and every argument-like bullet that is not one (before or without "Arguments:", or not parsed).
 * Undefined when the section is not there.
 */
const sectionLines = (heading: string): { lines: ArgumentLine[]; unread: string[] } | undefined => {
  const section = referenceSection(heading);
  if (section === undefined) return undefined;
  const lines: ArgumentLine[] = [];
  const unread: string[] = [];
  let armed = heading === SHARED;
  let parent: string | undefined;
  for (const line of section.split('\n')) {
    if (line === 'Arguments:') armed = true;
    if (!ARGUMENT_LIKE.test(line)) continue;
    const m = ARGUMENT_LINE.exec(line);
    const nested = m?.[1] === '  ';
    if (!armed || m === null || (nested && parent === undefined)) {
      unread.push(line);
      continue;
    }
    if (!nested) parent = m[2];
    lines.push({ path: nested ? `${parent}.${m[2]}` : m[2], text: m[3] });
  }
  return { lines, unread };
};

/** What the reference's line on an argument must open with (above), or undefined for one the schema does not describe. */
const schemaWords = (property: ListedProperty): string | undefined => {
  if (property.description === undefined) return undefined;
  const own = property.description.replace(/\s*More: references\/tools\.md#[a-z_]+\.$/, '');
  if (property.default === undefined) return own;
  const value = String(property.default).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`default ${value}(?!\\.?\\d)`, 'i').test(own) ? own : `${own} (default ${String(property.default)})`;
};

/** The line says the schema's words, and anything after them starts a new clause — not a word, nor a number's next digits. */
const opensWith = (line: string, words: string): boolean => {
  if (line === words) return true;
  const rest = line.slice(words.length);
  return line.startsWith(words) && /^\W/.test(rest) && !/^[.,]\d/.test(rest);
};

const headingOf = (tool: string, path: string): string => (SHARED_ARGUMENTS.has(path) ? SHARED : `\`${tool}\``);

describe("tools.md's argument lines say what the schemas say", () => {
  it("every argument a schema describes is listed, its line opening with the schema's words", () => {
    const drift: string[] = [];
    for (const [tool, properties] of schemas) {
      for (const [path, property] of properties) {
        const words = schemaWords(property);
        if (words === undefined || UNLISTED.has(path)) continue;
        const heading = headingOf(tool, path);
        const section = sectionLines(heading);
        const line = section?.lines.find((l) => l.path === path)?.text;
        const where = heading === SHARED ? `shared ${path}` : `${tool}.${path}`;
        if (section === undefined) drift.push(`${where}: tools.md has no "${heading}" section; the schema says "${words}"`);
        else if (line === undefined) drift.push(`${where}: not listed under "${heading}"; the schema says "${words}"`);
        else if (!opensWith(line, words)) drift.push(`${where}: tools.md says "${line}"; the schema says "${words}"`);
      }
    }
    expect([...new Set(drift)]).toEqual([]);
  });

  it('every argument line names an argument its tool takes and describes, once, under the heading it belongs to', () => {
    const stray: string[] = [];
    const undescribedSeen = new Set<string>();
    for (const heading of HEADINGS) {
      const tool = /^`([a-z_]+)`$/.exec(heading)?.[1];
      if (tool === undefined && heading !== SHARED) continue;
      const where = tool ?? SHARED;
      /** The argument this heading's line names, as its schema has it; undefined when the heading's tool takes none such. */
      const argumentOf = (path: string): ListedProperty | undefined => {
        if (SHARED_ARGUMENTS.has(path) !== (tool === undefined)) return undefined;
        if (tool !== undefined) return schemas.get(tool)?.get(path);
        return [...schemas.values()].map((p) => p.get(path)).find((p) => p !== undefined);
      };
      const { lines, unread } = sectionLines(heading) ?? { lines: [], unread: [] };
      const seen = new Set<string>();
      for (const { path } of lines) {
        if (seen.has(path)) stray.push(`${where}.${path}: listed twice in tools.md`);
        seen.add(path);
        const property = argumentOf(path);
        if (property === undefined) {
          stray.push(
            SHARED_ARGUMENTS.has(path) && tool !== undefined
              ? `${where}.${path}: listed under the tool; tools.md lists it once, under "${SHARED}"`
              : `${where}.${path}: listed in tools.md, but no such argument is in the schema`,
          );
        } else if (property.description === undefined) {
          if (LISTED_UNDESCRIBED.has(`${where}.${path}`)) undescribedSeen.add(`${where}.${path}`);
          else stray.push(`${where}.${path}: listed in tools.md, but the schema does not describe it, so nothing holds the line`);
        }
      }
      for (const line of unread) stray.push(`${where}: "${line}" reads like an argument line but is not one (outside "Arguments:", or not \`- \\\`name\\\`: text\`)`);
    }
    for (const path of LISTED_UNDESCRIBED) {
      if (!undescribedSeen.has(path)) stray.push(`${path}: not an argument tools.md lists and its schema leaves undescribed; drop it from LISTED_UNDESCRIBED`);
    }
    expect(stray).toEqual([]);
  });
});
