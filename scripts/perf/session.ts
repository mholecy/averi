import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { IosTreeSourceSetting } from '../../src/adapters/ios-node.js';
import { defaultDiscovery } from '../../src/adapters/discovery.js';
import { AdapterRegistry, defaultFactory, iosAdapterFor } from '../../src/mcp/registry.js';
import { createAveriServer } from '../../src/mcp/tools.js';
import { connectInProcess } from '../differential/connection.js';
import { LAB_WDA_DERIVED_DATA, LAB_WDA_PORT } from '../truth/lab-device.js';
import { callReply } from '../truth/replies.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function commitOf(root: string = ROOT): { head: string; subject: string; dirty: boolean } | undefined {
  const git = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  try {
    return { head: git('rev-parse', 'HEAD'), subject: git('log', '-1', '--format=%s'), dirty: git('status', '--porcelain', '--untracked-files=no') !== '' };
  } catch {
    return undefined;
  }
}

export function uncleanWarning(commit: ReturnType<typeof commitOf>): string | undefined {
  if (commit?.dirty === false) return undefined;
  const why = commit === undefined ? 'no git commit is read here' : 'a tracked file is modified';
  return `warning: ${why}, so scripts/perf/compare.ts will refuse this run: commit first to compare it`;
}

export interface AveriServer {
  client: Client;
  call(tool: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

export async function averiServer(o: { treeSource: IosTreeSourceSetting; driver: string; wdaPort?: number }): Promise<AveriServer> {
  const registry = new AdapterRegistry({
    factory: (p, deviceId, opts) =>
      p === 'android'
        ? defaultFactory(p, deviceId, opts)
        : iosAdapterFor(deviceId, opts?.treeSource ?? o.treeSource, { port: o.wdaPort ?? LAB_WDA_PORT, derivedDataPath: LAB_WDA_DERIVED_DATA }),
    discovery: defaultDiscovery,
  });
  const { client, close } = await connectInProcess({ createAveriServer }, registry, o.driver);
  return { client, call: (tool, args) => callReply(client, tool, args), close };
}
