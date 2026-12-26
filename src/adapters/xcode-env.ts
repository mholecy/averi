import { existsSync } from 'node:fs';
import { exec as defaultExec, ExecError, type ExecFn } from './exec.js';

type XcodeEnv = Record<string, string> | undefined;

const memo = new WeakMap<ExecFn, Promise<XcodeEnv>>();

export function detectXcodeEnv(exec: ExecFn = defaultExec): Promise<XcodeEnv> {
  const known = memo.get(exec);
  if (known !== undefined) return known;
  const probed = probe(exec);
  const env = probed.then((p) => p.env);
  memo.set(exec, env);
  const forget = () => void memo.delete(exec);
  probed.then(({ lasting }) => {
    if (!lasting) forget();
  }, forget);
  return env;
}

export async function simctl(exec: ExecFn, args: readonly string[], timeoutMs?: number) {
  const env = await detectXcodeEnv(exec);
  return exec('xcrun', ['simctl', ...args], { env, ...(timeoutMs ? { timeoutMs } : {}) });
}

/** About ten times what `xcrun` takes with its cache empty (0.9 s); with it filled, a few milliseconds. */
const PROBE_TIMEOUT_MS = 10_000;

/** xcode-select often points at CommandLineTools, which has no simctl; `DEVELOPER_DIR` avoids asking for sudo. */
async function probe(exec: ExecFn): Promise<{ env: XcodeEnv; lasting: boolean }> {
  if (process.env.DEVELOPER_DIR) return { env: undefined, lasting: true };
  try {
    await exec('xcrun', ['--find', 'simctl'], { timeoutMs: PROBE_TIMEOUT_MS });
    return { env: undefined, lasting: true };
  } catch (e) {
    const xcode = '/Applications/Xcode.app/Contents/Developer';
    if (existsSync(xcode)) return { env: { DEVELOPER_DIR: xcode }, lasting: e instanceof ExecError && e.exitCode !== null };
    if (e instanceof ExecError && e.didNotAnswer) throw e;
    throw new Error(
      'simctl not found: xcode-select points at CommandLineTools and no ' +
        '/Applications/Xcode.app — install Xcode or run ' +
        '`sudo xcode-select -s /path/to/Xcode.app/Contents/Developer`',
    );
  }
}
