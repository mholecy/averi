#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AdapterRegistry } from './registry.js';
import { installShutdownHandlers } from './lifecycle.js';
import { createAveriServer } from './tools.js';
import { packageVersion } from '../util/version.js';

// Importing this file connects stdio, so no test can: keep decisions out of it.
const registry = new AdapterRegistry();
const server = createAveriServer({ registry, version: await packageVersion() });

// Before `connect`, so no tool call runs without the handlers.
installShutdownHandlers({ dispose: () => registry.shutdown(), close: () => server.close() });

await server.connect(new StdioServerTransport());
