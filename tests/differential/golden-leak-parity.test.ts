import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCorpus, type Recording } from '../../scripts/differential/corpus.js';
import { inputsIn, IOS_INPUT_TYPES, type Input } from '../../scripts/differential/golden-spec/leak.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { parseDump } from '../helpers/android-dumps.js';

// The leak judge reads a raw tree's inputs on its own (golden-spec/leak.ts#inputsIn), no averi code. Over the committed
// truth corpus, every node averi's own parsers read as a `textfield` must be one of those inputs, with the same text and
// the same secure mark — or the judge would not judge what an agent is shown. The two ways they differ are named and
// counted here.

const CORPUS = fileURLToPath(new URL('../fixtures/truth/', import.meta.url));

interface Pairing {
  capture: string;
  key: string;
  harness: string | undefined;
  averi: string | null;
}

let corpus: Recording[];
const missing: string[] = [];
const differ: Pairing[] = [];
const secureDiffer: string[] = [];
const extra: { capture: string; input: Input; type: unknown }[] = [];
let paired = 0;

/** Each WDA input's own `placeholderValue`, by its input key (`<rawIdentifier>#<n>`, as inputsIn keys it). */
function placeholdersOf(payload: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const seen = new Map<string, number>();
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    const o = n as Record<string, unknown>;
    if (typeof o.type === 'string' && IOS_INPUT_TYPES.has(o.type.replace(/^XCUIElementType/, ''))) {
      const id = typeof o.rawIdentifier === 'string' ? o.rawIdentifier : '';
      const k = seen.get(id) ?? 0;
      seen.set(id, k + 1);
      out.set(`${id}#${k}`, o.placeholderValue);
    }
    Object.values(o).forEach(visit);
  };
  visit(JSON.parse(payload));
  return out;
}

const parsed = (r: Recording): UiNode => (r.source === 'uiautomator' ? parseDump(r.payload) : r.source === 'idb' ? parseIdbDescribeAll(r.payload) : parseWdaSource(r.payload));

/** The raw element type of an idb input that averi reads as no text field, by its identifier. */
function idbType(payload: string, id: string): unknown {
  return (JSON.parse(payload) as { AXUniqueId?: string; type?: string }[]).find((e) => (e.AXUniqueId ?? '') === id)?.type;
}

beforeAll(async () => {
  corpus = (await loadCorpus(CORPUS)).filter((r) => r.form === 'raw');
  for (const r of corpus) {
    const pool = inputsIn(r.payload, r.source);
    for (const field of [...everyNode(parsed(r))].filter((n) => n.role === 'textfield')) {
      const at = pool.findIndex((i) => i.key.replace(/#\d+$/, '') === (field.identifier ?? ''));
      if (at < 0) {
        missing.push(`${r.id} ${field.identifier ?? '(no identifier)'}`);
        continue;
      }
      const [input] = pool.splice(at, 1);
      paired++;
      if ((input.value ?? null) !== field.value) differ.push({ capture: r.id, key: input.key, harness: input.value, averi: field.value });
      if (input.secure !== (field.secure === true)) secureDiffer.push(`${r.id} ${input.key}: judge ${input.secure}, averi ${String(field.secure)}`);
    }
    for (const input of pool) extra.push({ capture: r.id, input, type: r.source === 'idb' ? idbType(r.payload, input.key.replace(/#\d+$/, '')) : undefined });
  }
});

describe("the leak judge's inputs against averi's parsers, over the committed truth corpus", () => {
  it('every text field averi reads is an input the judge reads', () => {
    expect(corpus.length).toBeGreaterThan(100);
    expect(paired).toBeGreaterThan(150);
    expect(missing).toEqual([]);
  });

  it('a field averi marks secure is one the judge reads secure, and only such a field', () => {
    expect(secureDiffer).toEqual([]);
  });

  it("their texts agree — but a WDA field whose value is its placeholder: empty to the judge, the placeholder to averi", () => {
    const placeholderOnly = differ.filter((d) => {
      const r = corpus.find((c) => c.id === d.capture);
      return r?.source === 'wda' && d.harness === undefined && d.averi !== null && placeholdersOf(r.payload).get(d.key) === d.averi;
    });
    expect(differ.filter((d) => !placeholderOnly.includes(d))).toEqual([]);
    // The count is the corpus's: a new capture of an empty WDA field moves it.
    expect(placeholderOnly.length).toBe(18);
  });

  it("an input the judge reads that averi reads as no text field: only idb's React Native multiline TextArea", () => {
    expect(extra.map((e) => [e.capture, e.input.key, e.type])).toEqual([['ios-rn-iphone17-ios27/rn-field.idb.json', 'lab.rn-field.M.field#0', 'TextArea']]);
  });
});
