import { resolve } from 'node:path';
import type { DeviceAdapter } from '../adapters/types.js';
import type { AveriConfig } from '../flow/config.js';
import { configDir, projectConfigPath, type ProjectConfig } from '../flow/load.js';
import { preflight } from './preflight.js';
import { FlowEngine, formatTrace, type EngineContext, type RunRequest } from '../flow/engine.js';
import { DEFAULT_BASELINE_DIR, Verifier, type AssertSpec } from '../verify/assert.js';
import { appHealth } from './app-health.js';
import { secretsOf, type LogSecrets } from './log-secrets.js';
import { finalFrame, legText } from './run-reply.js';
import { claimed, claimedError } from './claims.js';

export type ResolveAdapterFor = (cfg: AveriConfig) => Promise<DeviceAdapter>;


/** Beside averi.yaml, not in the server's working directory. */
export const baselineDirFor = (configPath?: string): string =>
  resolve(configDir(projectConfigPath(configPath)), DEFAULT_BASELINE_DIR);

interface EngineCall extends EngineContext {
  project: ProjectConfig;
}

async function runOnEngine(
  call: EngineCall,
  resolveAdapter: ResolveAdapterFor,
  request: RunRequest,
): Promise<{ adapter: DeviceAdapter; trace: string }> {
  const { cfg, env } = call.project;
  preflight(call.project, request, call.environment);
  const adapter = await resolveAdapter(cfg);
  try {
    const context = { env, environment: call.environment, session: call.session };
    const trace = await FlowEngine.run(cfg, adapter, context, request);
    return { adapter, trace: formatTrace(trace) };
  } catch (e) {
    throw claimedError(adapter, e);
  }
}

export async function runEnsureState(
  call: EngineCall & { state: string },
  resolveAdapter: ResolveAdapterFor,
): Promise<{ text: string; shot?: Buffer }> {
  const { adapter, trace } = await runOnEngine(call, resolveAdapter, { state: call.state });
  const { project } = call;
  // Side by side to save time: neither reads the other, and neither rejects for the device.
  const [health, final] = await Promise.all([appHealth(adapter, project.cfg, () => secretsOf(project)), finalFrame(adapter)]);
  const text = claimed([adapter], legText({ trace, final, health: health.line }));
  return final.frame === undefined ? { text } : { text, shot: await final.frame.shot.png() };
}

export async function runNamedFlow(
  call: EngineCall & { flow: string },
  resolveAdapter: ResolveAdapterFor,
): Promise<string> {
  const { adapter, trace } = await runOnEngine(call, resolveAdapter, { flow: call.flow });
  const { project } = call;
  const health = await appHealth(adapter, project.cfg, () => secretsOf(project));
  return claimed([adapter], legText({ trace, health: health.line }));
}

export interface AssertCall {
  adapter: DeviceAdapter;
  specs: AssertSpec[];
  baselineDir: string;
  /** `undefined`: there is no averi.yaml, so no app to ask about. */
  cfg: AveriConfig | undefined;
  /** Asked only when the app is gone and its log is shown. */
  readSecrets: () => Promise<LogSecrets>;
}

export async function runAsserts({ adapter, specs, baselineDir, cfg, readSecrets }: AssertCall): Promise<string> {
  // The reply is the assert results: an unreadable tree is each assert's FAIL line, not an error that drops them all.
  const results = await new Verifier(adapter, { baselineDir, persistentRead: 'fail' }).assertAll(specs);
  const health = cfg === undefined ? '' : (await appHealth(adapter, cfg, readSecrets)).line;
  return claimed([adapter], legText({ asserts: results, health }));
}
