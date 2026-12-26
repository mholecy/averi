import { existsSync } from 'node:fs';
import { exec as defaultExec, ExecError, type ExecFn } from './exec.js';

/** xcode-select often points at CommandLineTools, which has no simctl; `DEVELOPER_DIR` avoids asking for sudo. */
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

async function probe(exec: ExecFn): Promise<{ env: XcodeEnv; lasting: boolean }> {
  if (process.env.DEVELOPER_DIR) return { env: undefined, lasting: true };
  try {
    await exec('xcrun', ['--find', 'simctl']);
    return { env: undefined, lasting: true };
  } catch (e) {
    const xcode = '/Applications/Xcode.app/Contents/Developer';
    if (existsSync(xcode)) return { env: { DEVELOPER_DIR: xcode }, lasting: !(e instanceof ExecError && e.didNotAnswer) };
    throw new Error(
      'simctl not found: xcode-select points at CommandLineTools and no ' +
        '/Applications/Xcode.app — install Xcode or run ' +
        '`sudo xcode-select -s /path/to/Xcode.app/Contents/Developer`',
    );
  }
}
