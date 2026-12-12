/**
 * The message of whatever was thrown: a caught value need not be an Error,
 * so every site that quotes one needs the same guard. A util leaf, so every
 * layer can reach it.
 */
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The first line of what was thrown: the cause, without a stack, the stderr
 * beneath it or a paragraph of advice. What a one-line note, trace entry or
 * fail-closed reason quotes of an error.
 */
export const errorHeadline = (e: unknown): string => errorMessage(e).split('\n')[0];

/**
 * What `errorHeadline` leaves out of an Error: its message's later lines, each trimmed, the empty ones dropped, joined
 * as one line — or `undefined` when there are none. The scrubbed `message` alone, never `stderr`, `stdout`, `command`
 * or `cause` (ADR 0043). A failed tree read's advice (ui-tree/miss.ts#unreadAdvice) and adapters/ios-foreground.ts's,
 * which may not import ui-tree/.
 */
export const errorAfterHeadline = (error: Error): string | undefined => {
  const said = error.message.split('\n').slice(1).map((line) => line.trim()).filter((line) => line !== '');
  return said.length === 0 ? undefined : said.join(' ');
};
