import { bars } from './bars.known.js';
import { base } from './base.known.js';
import { edges } from './edges.known.js';
import { falseCovers } from './false-covers.known.js';
import { forms } from './forms.known.js';
import { held } from './held.known.js';
import { keypad } from './keypad.known.js';
import type { Known, KnownFile } from './known.js';
import { presented } from './presented.known.js';
import { reactNative } from './react-native.known.js';
import { text } from './text.known.js';
import { views } from './views.known.js';

export const KNOWN_FILES: readonly KnownFile[] = [base, presented, forms, edges, bars, falseCovers, text, reactNative, held, views, keypad];
export const KNOWN: Readonly<Record<string, Known>> = Object.assign({}, ...KNOWN_FILES.map((f) => f.known));
export const COUNTS: Readonly<Record<string, number>> = Object.assign({}, ...KNOWN_FILES.map((f) => f.counts));
