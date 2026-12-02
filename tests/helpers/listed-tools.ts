import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AdapterRegistry } from '../../src/mcp/registry.js';
import { createAveriServer } from '../../src/mcp/tools.js';

/** The tools/list result as the client receives it. */
export type ListToolsResult = Awaited<ReturnType<Client['listTools']>>;

/** One tool as tools/list gives it to an agent: its name, description and input schema. */
export type ListedTool = ListToolsResult['tools'][number];

/** One argument in a listed tool's input schema, as the tests read it: its words, its default, an object's arguments. */
export interface ListedProperty {
  description?: string;
  default?: unknown;
  properties?: Record<string, ListedProperty>;
}

/** A listed tool's arguments by name; none for a tool that is not listed. */
export const propertiesOf = (tool: ListedTool | undefined): Record<string, ListedProperty> =>
  (tool?.inputSchema.properties ?? {}) as Record<string, ListedProperty>;

/**
 * The server's surface as an agent reads it — tools/list and the initialize result's instructions — through a client
 * over an in-memory transport, with a registry that throws on any device: listing touches none. `result` is the
 * tools/list result as received, `tools` its tools by name. The constants the descriptions interpolate are whatever the
 * calling test file's module graph holds (its `vi.mock`s included).
 */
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
