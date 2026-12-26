import { readFileSync } from 'node:fs';

export const TOOLS_MD = readFileSync(new URL('../../skill/references/tools.md', import.meta.url), 'utf8');

export const referenceSection = (heading: string): string | undefined => {
  const start = TOOLS_MD.indexOf(`\n## ${heading}\n`);
  if (start < 0) return undefined;
  const end = TOOLS_MD.indexOf('\n## ', start + 1);
  return TOOLS_MD.slice(start + 1, end < 0 ? undefined : end);
};
