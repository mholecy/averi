import { readFile } from 'node:fs/promises';
import type { UiNode } from '../../src/adapters/types.js';
import { markWdaDialect } from '../../src/adapters/wda-source.js';

export async function stackedLayers(): Promise<Record<string, UiNode>> {
  const { screens } = JSON.parse(await readFile(new URL('../fixtures/wda-ui-snapshot-stacked-layers.json', import.meta.url), 'utf8')) as { screens: Record<string, UiNode> };
  return Object.fromEntries(Object.entries(screens).map(([name, tree]) => [name, markWdaDialect(tree)]));
}
