import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AdapterRegistry } from '../../src/mcp/registry.js';
import { createAveriServer } from '../../src/mcp/tools.js';

/** One tool as tools/list gives it to an agent: its name, description and input schema. */
export type ListedTool = Awaited<ReturnType<Client['listTools']>>['tools'][number];

/**
 * The server's surface as an agent reads it — tools/list and the initialize result's instructions — through a client
 * over an in-memory transport, with a registry that throws on any device: listing touches none. The constants the
 * descriptions interpolate are whatever the calling test file's module graph holds (its `vi.mock`s included).
 */
export async function listedSurface(): Promise<{ tools: Map<string, ListedTool>; instructions: string; close: () => Promise<void> }> {
  const untouched = (): never => {
    throw new Error('test harness: listing tools touches no device');
  };
  const registry = new AdapterRegistry({ factory: untouched, discovery: { list: untouched, check: untouched } });
  const server = createAveriServer({ registry, version: '0.0.0-test' });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'listed-tools', version: '0' });
  await client.connect(clientSide);
  const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
  const instructions = client.getInstructions() ?? '';
  return {
    tools,
    instructions,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
