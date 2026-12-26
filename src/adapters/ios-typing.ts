import { PRINTABLE_ASCII, refusalOf, type Typeable } from './typeable.js';

/** docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md */

const IDB_REFUSES = new RegExp(`[^${PRINTABLE_ASCII}\\n]`, 'u');

/**
 * Classes whose measured members arrived exact through `/wda/keys`. BMP only: a fill counts and slices in UTF-16 units.
 * © ® ™ are added back because Extended_Pictographic holds them.
 */
const WDA_ONLY = [
  '(?![\\p{Extended_Pictographic}\\uFF00-\\uFFFF])(?=[\\u0000-\\uFFFF])(?:',
  '(?=\\p{L})[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Han}]',
  '|(?=\\p{Script=Common})[\\p{N}\\p{P}\\p{S}]',
  '|[\\u00A0\\u202F]',
  ')|[\\u00A9\\u00AE\\u2122]',
].join('');

const WDA_REFUSES = new RegExp(`(?![${PRINTABLE_ASCII}\\n]|${WDA_ONLY})[\\s\\S]`, 'u');

const BY_HAND = 'use a value without it, or enter it by hand.';

/**
 * fb-idb maps the whole string through its KEY_MAP first: one character outside printable ASCII and `\n` fails the
 * whole call, nothing typed.
 */
export const IDB_TYPEABLE: Typeable = {
  refuses: IDB_REFUSES,
  says: "on iOS averi types only printable ASCII (U+0020–U+007E): `idb ui text` has no key for any other character and fails the whole call",
  otherPath: `A project whose tree source is WebDriverAgent types it (\`ios.treeSource: auto\`, the default, once WebDriverAgent comes up, or \`wda\`; ADR 0037); otherwise ${BY_HAND}`,
  widerPath: {
    refuses: WDA_REFUSES,
    blockedBy: (char) => `averi has no typing path on iOS for this value (WebDriverAgent's \`/wda/keys\` is not measured for ${char}; ADR 0037): ${BY_HAND}`,
  },
};

export const idbTypingRefusal = (text: string, typeable: Typeable = IDB_TYPEABLE): string =>
  refusalOf(text, typeable) ?? `cannot type it: ${typeable.says}`;

export const WDA_TYPEABLE: Typeable = {
  refuses: WDA_REFUSES,
  says:
    'on iOS with WebDriverAgent averi types printable ASCII, and through `/wda/keys` the letters of the Latin, Greek, ' +
    'Cyrillic and Han scripts, common punctuation, symbols and numbers, NBSP and U+202F of the Basic Multilingual Plane; ' +
    'an emoji, a combining mark, a format character or any other character is not measured through `/wda/keys`',
  otherPath: 'Use a value without it, or enter it by hand.',
};

/** idb wherever it can: WDA's typing is slower and grows with the length. */
export type TypingPath = 'idb' | 'wda';

export function typingPathOf(text: string): TypingPath {
  return IDB_REFUSES.test(text) ? 'wda' : 'idb';
}
