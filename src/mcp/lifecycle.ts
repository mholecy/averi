/**
 * The MCP SDK's client closes a server by stdin EOF, 2 s later SIGTERM, 2 s later SIGKILL. Neither of the first two
 * releases a WebDriverAgent by itself, so both start one shutdown that must end before the SIGKILL.
 * docs/bugs/2026-09-18-wda-orphan-after-server-restart.md
 */

export type ShutdownSignal = 'SIGTERM' | 'SIGINT' | 'SIGHUP';
export const SHUTDOWN_SIGNALS: readonly ShutdownSignal[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/** Under the 2 s between SIGTERM and SIGKILL, with room for the exit itself. */
export const SHUTDOWN_BUDGET_MS = 1_500;
const CLOSE_BUDGET_MS = 200;

export interface ShutdownHooks {
  dispose: () => Promise<void>;
  close?: () => Promise<void>;
  budgetMs?: number;
  input?: ShutdownInput;
  on?: (signal: ShutdownSignal, handler: () => void) => void;
  exit?: (code: number) => void;
}

export interface ShutdownInput {
  once(event: 'end', listener: () => void): unknown;
}

/**
 * `once`, so the same signal again meets Node's default handler and kills the process: a second Ctrl-C forces the quit.
 * Exit code 0, not 128+n: the signal was handled.
 */
export function installShutdownHandlers(hooks: ShutdownHooks): void {
  const input = hooks.input ?? process.stdin;
  const on = hooks.on ?? ((signal, handler) => process.once(signal, handler));
  const exit = hooks.exit ?? ((code) => process.exit(code));
  let running: Promise<void> | undefined;
  const begin = (): void => {
    running ??= shutdown(hooks, exit);
  };
  input.once('end', begin);
  for (const signal of SHUTDOWN_SIGNALS) on(signal, begin);
}

export async function shutdown(hooks: ShutdownHooks, exit: (code: number) => void): Promise<void> {
  await withinBudget(hooks.dispose().catch(() => undefined), hooks.budgetMs ?? SHUTDOWN_BUDGET_MS);
  if (hooks.close) await withinBudget(hooks.close().catch(() => undefined), CLOSE_BUDGET_MS);
  exit(0);
}

function withinBudget(work: Promise<void>, budgetMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
    timer.unref();
  });
  return Promise.race([work, budget]).finally(() => clearTimeout(timer));
}
