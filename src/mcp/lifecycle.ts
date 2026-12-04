/**
 * Process shutdown for the MCP server: release device-bound resources, then
 * exit — within a budget.
 *
 * Why this exists: the MCP SDK's stdio client closes a server in three steps —
 * stdin EOF, 2 s later SIGTERM, 2 s later SIGKILL (measured 2026-09-18 in
 * @modelcontextprotocol/sdk client/stdio.js). Neither of the first two frees
 * what the adapters own (a WebDriverAgent) by itself. The SDK's
 * StdioServerTransport tells no one about the EOF (1.29 calls no onclose):
 * left to itself, an idle server merely runs out of work and exits with only
 * Node's 'exit' hooks run, and a BUSY one — a tool call in flight, an
 * xcodebuild wedged — keeps running into the SIGTERM; and Node runs no 'exit'
 * hook for a signal. So the EOF and every signal start ONE shutdown — dispose,
 * close, exit 0 — that must finish inside the SIGKILL window, or the orphan
 * comes back on the slow path
 * (docs/bugs/2026-09-18-wda-orphan-after-server-restart.md). A tool call in
 * flight is not awaited: the client that sent it has gone, and the exit ends
 * it wherever it stands.
 *
 * Kept separate from server.ts so the policy is testable: server.ts is the
 * `bin` and connects stdio on import.
 */

export type ShutdownSignal = 'SIGTERM' | 'SIGINT' | 'SIGHUP';
export const SHUTDOWN_SIGNALS: readonly ShutdownSignal[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/** Inside the SDK's 2 s SIGTERM→SIGKILL window, with room for exit itself. */
export const SHUTDOWN_BUDGET_MS = 1_500;
/** A transport close is a flush of pending stdout; it never earns more than this. */
const CLOSE_BUDGET_MS = 200;

export interface ShutdownHooks {
  /** Release device-bound resources (the registry). Awaited up to `budgetMs`; a rejection counts as done. */
  dispose: () => Promise<void>;
  /** Close the MCP transport so a half-written response frame is flushed. Best effort. */
  close?: () => Promise<void>;
  budgetMs?: number;
  /** Seams for tests — production uses process.stdin / process.once / process.exit. */
  input?: ShutdownInput;
  on?: (signal: ShutdownSignal, handler: () => void) => void;
  exit?: (code: number) => void;
}

/** The stream whose end is the client's close: only its 'end' is listened to. */
export interface ShutdownInput {
  once(event: 'end', listener: () => void): unknown;
}

/**
 * Register the handlers — `input`'s 'end' and one per signal — onto ONE
 * shutdown, memoised: whichever comes first starts it, and a later one joins
 * it rather than starting a second, which would dispose again (finding
 * nothing left) and exit 0 while the first dispose still runs. So the
 * client's EOF then its SIGTERM, or a SIGTERM then a SIGINT, dispose once
 * and exit once, when that dispose is done.
 *
 * Signals are `once`, deliberately: the SAME signal again while the shutdown
 * is still disposing meets Node's default handler and kills the process
 * outright (status 128+n) — the "second Ctrl-C forces quit" convention, and
 * the escape hatch if the budget itself is ever wrong. Exit code 0,
 * deliberately: 128+n is what a shell reports for a process KILLED by a
 * signal; this one handled it and shut down cleanly. `process.exit` then runs
 * the 'exit' hooks — adapters/wda-runner.ts#WdaRunner's kill of its xcodebuild among them — as a backstop for
 * anything dispose did not reach.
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

/** Exported for tests. */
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
