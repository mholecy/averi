import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AdapterRegistry } from '../../src/mcp/registry.js';
import type { Side } from './side.js';

/**
 * Every step of a close is tried whatever the one before it threw: a dead device must not keep child processes alive.
 */
export interface InProcess {
  client: Client;
  close(): Promise<void>;
}

export async function connectInProcess(averi: Pick<Side, 'createAveriServer'>, registry: AdapterRegistry, driver: string): Promise<InProcess> {
  const client = new Client({ name: driver, version: '0' });
  let server: ReturnType<Side['createAveriServer']> | undefined;
  // Typed as this checkout's registry; an older side's may lack shutdown.
  const { shutdown } = registry as { shutdown?: () => Promise<void> };
  const close = async (): Promise<void> => {
    const failures: unknown[] = [];
    for (const step of [() => client.close(), async () => server?.close(), async () => shutdown?.call(registry)]) {
      try {
        await step();
      } catch (e) {
        failures.push(e);
      }
    }
    if (failures.length > 0) throw failures[0];
  };
  try {
    // Inside the try: a server that cannot be built still leaves the registry shut down.
    server = averi.createAveriServer({ registry, version: driver });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);
  } catch (e) {
    await close().catch(() => undefined);
    throw e;
  }
  return { client, close };
}
