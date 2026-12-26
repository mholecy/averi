import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listedSurface, propertiesOf, type ListedProperty } from '../helpers/listed-tools.js';
import { referenceSection, TOOLS_MD } from '../helpers/tools-reference.js';

/**
 * A line must open with the schema's description, then its default when the description does not state it. Read through
 * tools/list, as an agent does, so every constant is real.
 */

const SHARED = 'Shared arguments';
const SHARED_ARGUMENTS: ReadonlySet<string> = new Set(['configPath', 'environment']);
const UNLISTED: ReadonlySet<string> = new Set(['platform']);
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

const HEADINGS = [...TOOLS_MD.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

const ARGUMENT_LIKE = /^\s*- `[^`]*`:/;
const ARGUMENT_LINE = /^( {0,2})- `([A-Za-z0-9_]+)`: (.*)$/;

interface ArgumentLine {
  path: string;
  text: string;
}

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

const schemaWords = (property: ListedProperty): string | undefined => {
  if (property.description === undefined) return undefined;
  const own = property.description.replace(/\s*More: references\/tools\.md#[a-z_]+\.$/, '');
  if (property.default === undefined) return own;
  const value = String(property.default).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`default ${value}(?!\\.?\\d)`, 'i').test(own) ? own : `${own} (default ${String(property.default)})`;
};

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
    for (const heading of HEADINGS) {
      const tool = /^`([a-z_]+)`$/.exec(heading)?.[1];
      if (tool === undefined && heading !== SHARED) continue;
      const where = tool ?? SHARED;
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
          stray.push(`${where}.${path}: listed in tools.md, but the schema does not describe it, so nothing holds the line`);
        }
      }
      for (const line of unread) stray.push(`${where}: "${line}" reads like an argument line but is not one (outside "Arguments:", or not \`- \\\`name\\\`: text\`)`);
    }
    expect(stray).toEqual([]);
  });
});
