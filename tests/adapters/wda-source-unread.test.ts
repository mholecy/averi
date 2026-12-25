import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SOURCE_ROUTE } from '../../src/adapters/wda.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';

// What the read leaves out (wda.ts#SOURCE_ROUTE, A248) is nothing the parser reads: every raw WebDriverAgent payload
// under tests/fixtures parses to the same tree with those keys gone.

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** The attributes the exclusion prints under their own name; every other one is `is<Name>` (XCUIApplication+FBHelpers.m). */
const NOT_PREFIXED = new Set(['frame', 'nativeFrame', 'placeholderValue', 'traits', 'minValue', 'maxValue']);
const excludedKeys = new Set(
  new URLSearchParams(SOURCE_ROUTE.split('?')[1]).get('excluded_attributes')!.split(',')
    .map((name) => (NOT_PREFIXED.has(name) ? name : `is${name[0].toUpperCase()}${name.slice(1)}`)),
);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A `/source` root, in its envelope or bare: a node with a `type` and a `rect` (idb's elements have a `frame` and no `rect`). */
const isWdaRoot = (v: unknown): boolean => isObject(v) && typeof v.type === 'string' && isObject(v.rect);

/** `payload` as WebDriverAgent sends it with the exclusion: the keys gone from every node, whatever its depth. */
function withoutExcluded(payload: unknown): { payload: unknown; removed: number } {
  let removed = 0;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObject(v)) return v;
    const kept = Object.entries(v).filter(([key]) => !excludedKeys.has(key));
    removed += Object.keys(v).length - kept.length;
    return Object.fromEntries(kept.map(([key, value]) => [key, walk(value)]));
  };
  return { payload: walk(payload), removed };
}

const payloads = readdirSync(FIXTURES, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.json'))
  .map((file) => ({ file, payload: JSON.parse(readFileSync(`${FIXTURES}${file}`, 'utf8')) as unknown }))
  .filter(({ payload }) => isWdaRoot(payload) || (isObject(payload) && isWdaRoot(payload.value)));

describe('the attributes /source leaves out are none the parser reads', () => {
  it('the committed payloads carry them, so removing them is a test', () => {
    expect(payloads.length).toBeGreaterThan(60);
    const carrying = payloads.filter(({ payload }) => withoutExcluded(payload).removed > 0);
    expect(carrying.length).toBeGreaterThan(50);
  });

  it.each(payloads)('$file parses to the same tree without them', ({ payload }) => {
    expect(parseWdaSourceValue(withoutExcluded(payload).payload)).toEqual(parseWdaSourceValue(payload));
  });
});
