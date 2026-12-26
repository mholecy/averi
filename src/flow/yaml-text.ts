import { Alias, LineCounter, parseDocument, visit, type Document, type YAMLError } from 'yaml';

type ProblemCode = YAMLError['code'];

const PROBLEMS: Partial<Record<ProblemCode, string>> = {
  BAD_DQ_ESCAPE: 'an unknown \\ escape in a double-quoted value; single quotes keep a \\ as it is',
  BAD_INDENT: 'the indentation does not fit the lines above, or a { or [ is not closed',
  BAD_SCALAR_START: 'a value that starts with a reserved character must be quoted',
  BLOCK_AS_IMPLICIT_KEY: 'a second "key: value" on one line; a value that holds ": " must be quoted',
  DUPLICATE_KEY: 'the same key twice in one mapping',
  MISSING_CHAR: 'a closing quote or bracket, a comma or a colon is missing',
  MULTIPLE_DOCS: 'a second document (---); the file holds one',
  TAB_AS_INDENT: 'a tab in the indentation; use spaces',
  TAG_RESOLVE_FAILED: 'an unknown !tag; a value that starts with ! must be quoted',
  UNEXPECTED_TOKEN: 'text where none may stand; a value that starts with |, > or - or holds a quote must be quoted whole',
};

const at = (lines: LineCounter, offset: number): string => {
  const { line, col } = lines.linePos(offset);
  return `at line ${line}, column ${col}`;
};

/** Never the parser's own message, nor the error as a cause: both may quote the file, and a value may be a password. */
const worded = ({ code, pos }: YAMLError, lines: LineCounter): string => {
  const problem = PROBLEMS[code];
  return `YAML ${code} ${at(lines, pos[0])}${problem === undefined ? '' : `: ${problem}`}`;
};

function unresolvedAlias(doc: Document): number | undefined {
  let offset: number | undefined;
  visit(doc, {
    Alias(_, alias: Alias) {
      if (alias.resolve(doc) !== undefined) return undefined;
      offset = alias.range?.[0];
      return visit.BREAK;
    },
  });
  return offset;
}

export function parseYamlText(text: string, source: string): unknown {
  const lines = new LineCounter();
  const doc = parseDocument(text, { prettyErrors: false, lineCounter: lines, logLevel: 'error' });
  if (doc.errors.length > 0) throw new Error(`Invalid ${source}: ${worded(doc.errors[0], lines)}`);
  for (const warning of doc.warnings) console.error(`averi: ${source}: ${worded(warning, lines)}`);
  try {
    return doc.toJS();
  } catch {
    const offset = unresolvedAlias(doc);
    throw new Error(
      `Invalid ${source}: ` +
        (offset === undefined ?
          'its YAML aliases (*name) could not be expanded'
        : `YAML alias (*name) ${at(lines, offset)} names no anchor before it; a value that starts with * must be quoted`),
    );
  }
}
