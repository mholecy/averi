import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { filesUnder, hitsIn, ROOT, type Rule } from '../../helpers/path-hygiene.js';

const BATCH_DIRS = ['scripts/truth/batch', 'tests/truth/batch', ...readdirSync(join(ROOT, 'tests', 'fixtures')).filter((n) => n.startsWith('batch')).map((n) => `tests/fixtures/${n}`)];

const UUID_RULE = 'a UUID (a device udid or any other id)';
const UUID: Rule = { what: UUID_RULE, re: new RegExp(['[0-9A-F]{8}', '[0-9A-F]{4}', '[0-9A-F]{4}', '[0-9A-F]{4}', '[0-9A-F]{12}'].join('-'), 'i') };

describe("the batch module's directories hold no UUID (T2 S4)", () => {
  it('scans something: the module, its tests', () => {
    const files = BATCH_DIRS.flatMap(filesUnder);
    expect(files.some((f) => f.startsWith('scripts/truth/batch/'))).toBe(true);
    expect(files).toContain(relative(ROOT, join(import.meta.dirname, 'hygiene.test.ts')));
  });

  it('no file holds a UUID', () => {
    expect(hitsIn(BATCH_DIRS.flatMap(filesUnder), [UUID])).toEqual([]);
  });

  it('the rule catches a UUID in either case, and no placeholder', () => {
    expect(UUID.re.test(['ABCDEF01', '2345', '6789', 'abcd', 'EF0123456789'].join('-'))).toBe(true);
    expect(UUID.re.test('LAB-SIMULATOR-UDID, AN-INDEX-UUID')).toBe(false);
  });
});
