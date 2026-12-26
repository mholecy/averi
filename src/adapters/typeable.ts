import { withNoteLine } from '../util/note-line.js';

/**
 * Data, not a method: ui-tree/read-handoff.ts makes every adapter method it does not know an async action.
 * docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md
 */
export interface Typeable {
  /**
   * Matches one character. `u`-flagged, so a surrogate pair is one character; no `g` or `y`, so a match keeps no state.
   */
  readonly refuses: RegExp;
  /** Completes "cannot type U+…: ": one clause, no full stop. */
  readonly says: string;
  /** Whole sentences, ending with a full stop. */
  readonly otherPath: string;
  /**
   * Another configuration of the platform that types more. `blockedBy` replaces `otherPath` when that path refuses the
   * value too.
   */
  readonly widerPath?: Pick<Typeable, 'refuses'> & { blockedBy(char: string): string };
  /** Goes on a line of its own, last. */
  readonly note?: string;
}

/** The body of a RegExp character class. */
export const PRINTABLE_ASCII = '\\x20-\\x7e';

export const NOT_PRINTABLE_ASCII = new RegExp(`[^${PRINTABLE_ASCII}]`, 'u');

export const codePoint = (ch: string): string => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** A space other than U+0020 is said to be one: quoted, it reads as a plain space. */
function named(ch: string): string {
  if (/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(ch)) return `${codePoint(ch)} '${ch}'`;
  if (/^\p{Zs}$/u.test(ch)) return `${codePoint(ch)} (a space other than U+0020)`;
  return codePoint(ch);
}

function blockedRemedy(text: string, wider: NonNullable<Typeable['widerPath']>): string | undefined {
  const ch = text.match(wider.refuses)?.[0];
  return ch === undefined ? undefined : wider.blockedBy(named(ch));
}

/** Names the first refused character, never the value around it: a value may be a credential. */
export function refusalOf(text: string, typeable: Typeable): string | undefined {
  const ch = text.match(typeable.refuses)?.[0];
  if (ch === undefined) return undefined;
  const remedy = (typeable.widerPath && blockedRemedy(text, typeable.widerPath)) ?? typeable.otherPath;
  return withNoteLine(`cannot type ${named(ch)}: ${typeable.says}. Refused before anything was sent — nothing tapped, cleared or typed. ${remedy}`, typeable.note);
}
