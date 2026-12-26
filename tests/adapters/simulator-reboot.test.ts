import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { rebootSimulatorAdvice } from '../../src/adapters/simulator-reboot.js';

/** Comments are stripped and only the text form is matched: running the command is not advising it. */
const SRC = fileURLToPath(new URL('../../src', import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/** TypeScript's printer, not a regex: // inside a string is no comment. It escapes non-ASCII characters. */
const withoutComments = (text: string): string =>
  ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile('scan.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS));

describe('rebootSimulatorAdvice — the one owner of the simulator reboot hint', () => {
  it('names the bound UDID in both halves of the command, as a code span, as a clause the caller leads into', () => {
    expect(rebootSimulatorAdvice('AAAA-1111')).toBe(
      'reboot the simulator (`xcrun simctl shutdown AAAA-1111 && xcrun simctl boot AAAA-1111`)',
    );
  });

  it('the comment stripper keeps code and strings, whatever surrounds a `//`, and drops only comments', () => {
    const scanned = (code: string): boolean => /simctl (shutdown|boot)\b/.test(withoutComments(code));
    expect(scanned("foo();// xcrun simctl boot X\n")).toBe(false);
    expect(scanned('/** xcrun simctl shutdown X */\nexport const a = 1;\n')).toBe(false);
    expect(scanned("const a = 1; /* xcrun simctl boot X */\n")).toBe(false);
    expect(scanned("const u = 'http://x'; const m = 'xcrun simctl boot X';\n")).toBe(true);
    expect(scanned("const u = 'a // b'; const m = 'xcrun simctl boot X';\n")).toBe(true);
    expect(scanned("const g = 'src/**/*.ts'; const m = 'xcrun simctl boot X'; // */\n")).toBe(true);
    expect(scanned('const m = `see // then xcrun simctl boot ${id}`;\n')).toBe(true);
  });

  it('no other file under src/ spells `simctl shutdown` or `simctl boot` in code — every reboot hint comes from the builder', () => {
    const spellers = sourceFiles(SRC)
      .filter((file) => /simctl (shutdown|boot)\b/.test(withoutComments(readFileSync(file, 'utf8'))))
      .map((file) => relative(SRC, file));
    expect(
      spellers,
      'a message under src/ spells the simulator reboot command itself — build it with ' +
        'rebootSimulatorAdvice(udid) from src/adapters/simulator-reboot.ts instead (comments are ignored)',
    ).toEqual(['adapters/simulator-reboot.ts']);
  });
});
