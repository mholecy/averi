import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AdapterRegistry } from '../../src/mcp/registry.js';
import { createAveriServer } from '../../src/mcp/tools.js';

export type ListToolsResult = Awaited<ReturnType<Client['listTools']>>;

export type ListedTool = ListToolsResult['tools'][number];

export interface ListedProperty {
  description?: string;
  default?: unknown;
  properties?: Record<string, ListedProperty>;
}

export const propertiesOf = (tool: ListedTool | undefined): Record<string, ListedProperty> =>
  (tool?.inputSchema.properties ?? {}) as Record<string, ListedProperty>;

export async function listedSurface(): Promise<{
  result: ListToolsResult;
  tools: Map<string, ListedTool>;
  instructions: string;
  close: () => Promise<void>;
}> {
  const untouched = (): never => {
    throw new Error('test harness: listing tools touches no device');
  };
  const registry = new AdapterRegistry({ factory: untouched, discovery: { list: untouched, check: untouched } });
  const server = createAveriServer({ registry, version: '0.0.0-test' });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'listed-tools', version: '0' });
  await client.connect(clientSide);
  const result = await client.listTools();
  const tools = new Map(result.tools.map((t) => [t.name, t]));
  const instructions = client.getInstructions() ?? '';
  return {
    result,
    tools,
    instructions,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
