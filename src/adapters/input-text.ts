/**
 * What Android's `input text` does with a control character. A leaf, so that interact/ need not import the Android
 * adapter for it.
 */

/** Also refused under iOS. */
export const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function inputTextControlFate(ch: string): string {
  if (ch === '\n' || ch === '\r') {
    return `may turn it into a key event (${ch === '\n' ? 'a newline' : 'a return'} into ENTER, which submits the form mid-fill)`;
  }
  return 'may send it as a key event';
}

/** `pressKey('enter')` only for a newline or a return: for any other character it would submit the form. */
export function controlCharRemedy(ch: string): string {
  if (ch === '\n' || ch === '\r') return "Type the text without it and send the key deliberately — pressKey('enter') (the `press_key` tool, `key: enter`).";
  if (ch === '\t') return 'Type the text without it; there is no tab key, so a tab cannot be typed.';
  return 'Type the text without it; there is no key for it, so it cannot be typed.';
}
