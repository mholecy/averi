import { existsSync } from 'node:fs';
import { exec as defaultExec, type ExecFn } from './exec.js';

/** xcode-select often points at CommandLineTools, which has no simctl; `DEVELOPER_DIR` avoids asking for sudo. */
const memo = new WeakMap<ExecFn, Promise<Record<string, string> | undefined>>();

export function detectXcodeEnv(exec: ExecFn = defaultExec): Promise<Record<string, string> | undefined> {
  let promise = memo.get(exec);
  if (!promise) {
    promise = probe(exec);
    memo.set(exec, promise);
  }
  return promise;
}

export async function simctl(exec: ExecFn, args: readonly string[], timeoutMs?: number) {
  const env = await detectXcodeEnv(exec);
  return exec('xcrun', ['simctl', ...args], { env, ...(timeoutMs ? { timeoutMs } : {}) });
}

async function probe(exec: ExecFn): Promise<Record<string, string> | undefined> {
  if (process.env.DEVELOPER_DIR) return undefined;
  try {
    await exec('xcrun', ['--find', 'simctl']);
    return undefined;
  } catch {
    const xcode = '/Applications/Xcode.app/Contents/Developer';
    if (existsSync(xcode)) return { DEVELOPER_DIR: xcode };
    throw new Error(
      'simctl not found: xcode-select points at CommandLineTools and no ' +
        '/Applications/Xcode.app — install Xcode or run ' +
        '`sudo xcode-select -s /path/to/Xcode.app/Contents/Developer`',
    );
  }
}
