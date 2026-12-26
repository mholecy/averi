export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const errorHeadline = (e: unknown): string => errorMessage(e).split('\n')[0];

/**
 * The scrubbed message alone, never `stderr`, `stdout`, `command` or `cause`:
 * docs/adr/0043-a-failed-host-commands-words-have-one-seam.md
 */
export const errorAfterHeadline = (error: Error): string | undefined => {
  const said = error.message.split('\n').slice(1).map((line) => line.trim()).filter((line) => line !== '');
  return said.length === 0 ? undefined : said.join(' ');
};

/** The same error, changed in place, so its class and fields stay; a frozen one is left as it is. */
export function endingWith(e: unknown, line: string): unknown {
  if (!(e instanceof Error)) return e;
  const was = e.message;
  const said = `${was}\n${line}`;
  if (!Reflect.set(e, 'message', said)) return e;
  Reflect.set(e, 'stack', e.stack?.replace(was, () => said));
  return e;
}
