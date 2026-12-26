/**
 * For words a person pastes into the host's shell. A word for the device's sh goes through
 * src/adapters/adb-shell.ts#shellQuote, which quotes `=` too.
 */

export const singleQuoted = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

export const shellQuote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : singleQuoted(s));
