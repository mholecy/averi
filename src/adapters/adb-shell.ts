/**
 * `adb shell` joins its arguments unescaped and the device's `sh` splits them again, so every device word is quoted
 * here. Never for `adb exec-out`: there the adb client quotes each word after the first itself.
 */

/**
 * Leaves out `=`, `~` and `#`, which `sh` interprets at some positions, and non-ASCII, which depends on the device's
 * locale.
 */
const PLAIN_WORD_RE = /^[A-Za-z0-9_@%+:,./-]+$/;

export function shellQuote(word: string): string {
  if (PLAIN_WORD_RE.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function shellCommandLine(argv: readonly string[]): string {
  return argv.map(shellQuote).join(' ');
}

export function adbShellArgv(serial: string, argv: readonly string[]): string[] {
  return ['-s', serial, 'shell', ...argv.map(shellQuote)];
}
