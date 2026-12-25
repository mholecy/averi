import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SOURCE_ROUTE } from '../../src/adapters/wda.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';

// What the read leaves out (wda.ts#SOURCE_ROUTE, A248) is nothing the parser reads: every raw WebDriverAgent payload
// under tests/fixtures parses to the same tree with those keys gone. None of them holds a slider or a stepper, the only
// elements with `minValue` and `maxValue`, so SLIDER_AND_STEPPER, made up, stands in for those two.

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

const ranged = (type: string, y: number) => ({
  type, rawIdentifier: `${type}.id`, name: type, label: type, value: '50 %', rect: { x: 20, y, width: 300, height: 40 },
  frame: `{{20, ${y}}, {300, 40}}`, isVisible: '1', isAccessible: '1', isEnabled: '1', minValue: '0', maxValue: '100',
});
const SLIDER_AND_STEPPER = {
  value: { type: 'Application', label: 'Made up', rect: { x: 0, y: 0, width: 402, height: 874 }, isVisible: '1', children: [ranged('Slider', 100), ranged('Stepper', 200)] },
  sessionId: null,
};

describe('the attributes /source leaves out are none the parser reads', () => {
  it('the committed payloads carry them, so removing them is a test', () => {
    expect(payloads.length).toBeGreaterThan(60);
    const carrying = payloads.filter(({ payload }) => withoutExcluded(payload).removed > 0);
    expect(carrying.length).toBeGreaterThan(50);
  });

  it.each(payloads)('$file parses to the same tree without them', ({ payload }) => {
    expect(parseWdaSourceValue(withoutExcluded(payload).payload)).toEqual(parseWdaSourceValue(payload));
  });

  it('a slider and a stepper parse to the same nodes without their minValue and maxValue', () => {
    const { payload, removed } = withoutExcluded(SLIDER_AND_STEPPER);
    expect(removed).toBe(6); // frame, minValue and maxValue of each
    expect(parseWdaSourceValue(payload)).toEqual(parseWdaSourceValue(SLIDER_AND_STEPPER));
  });
});
