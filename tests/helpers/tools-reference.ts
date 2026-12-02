import { readFileSync } from 'node:fs';

/** The full reference, skill/references/tools.md, as shipped: prose no import reaches. */
export const TOOLS_MD = readFileSync(new URL('../../skill/references/tools.md', import.meta.url), 'utf8');

/**
 * The reference's section under one `## ` heading (a tool's is its backticked name), from the heading line up to the
 * next `## ` heading or the end of the file; undefined when no heading reads exactly that.
 */
export const referenceSection = (heading: string): string | undefined => {
  const start = TOOLS_MD.indexOf(`\n## ${heading}\n`);
  if (start < 0) return undefined;
  const end = TOOLS_MD.indexOf('\n## ', start + 1);
  return TOOLS_MD.slice(start + 1, end < 0 ? undefined : end);
};
