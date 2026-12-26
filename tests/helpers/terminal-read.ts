import type { UiNode } from '../../src/adapters/types.js';

/**
 * A poisoned tree, not a read that throws: the read seam under test (ui-tree/read-tree.ts#readTreeOrMiss) could swallow
 * a throw and poll on to the deadline.
 */
export function boundReads(limit: number, read: () => Promise<UiNode>): () => Promise<UiNode> {
  let reads = 0;
  return async () => (++reads > limit ? polledPast(reads, limit) : read());
}

function polledPast(readNo: number, limit: number): UiNode {
  const stop = (): never => {
    throw new Error(`polled past a terminal read (read ${readNo}; the test expects at most ${limit})`);
  };
  return new Proxy({} as UiNode, {
    get: (_target, key) => (key === 'then' || typeof key === 'symbol' ? undefined : stop()),
    has: stop,
    ownKeys: stop,
  });
}
