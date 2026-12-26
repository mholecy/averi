import { readFile } from 'node:fs/promises';
import type { UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';

export const capture = async (name: string): Promise<UiNode> => parseWdaSource(await readFile(new URL(`../fixtures/wda-capture-${name}.json`, import.meta.url), 'utf8'));

export const flagless = (e: Record<string, unknown>): Record<string, unknown> => {
  const { isVisible: _v, isAccessible: _a, children, ...rest } = e;
  return { ...rest, children: ((children as Record<string, unknown>[]) ?? []).map(flagless) };
};
