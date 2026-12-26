import { CONTROL_CHAR_RE, controlCharRemedy, inputTextControlFate } from '../adapters/input-text.js';
import { codePoint, refusalOf, type Typeable } from '../adapters/typeable.js';
import type { DeviceAdapter } from '../adapters/types.js';
import { withNoteLine } from '../util/note-line.js';

const SHORT_ESCAPES: Readonly<Record<string, string>> = { '\n': '\\n', '\t': '\\t', '\r': '\\r' };

/** Not `JSON.stringify`: it leaves DEL raw, invisible in the message. */
function visibleEscape(ch: string): string {
  return `"${SHORT_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`}"`;
}

/**
 * Call before anything is sent: an adapter's own check comes after a fill's tap and clear. A control character is a
 * key, and a newline may submit the form. The error names the character, never the value: it may be a credential.
 * docs/adr/0037
 */
export function assertTypeable(value: string, typeable: Typeable): void {
  const match = value.match(CONTROL_CHAR_RE);
  if (match === null) {
    const refusal = refusalOf(value, typeable);
    if (refusal !== undefined) throw new Error(refusal);
    return;
  }
  const ch = match[0];
  const code = codePoint(ch);
  throw new Error(
    withNoteLine(
      `cannot type ${code} (${visibleEscape(ch)}, a control character): it is a key, not text — on Android ` +
        `\`input text\` ${inputTextControlFate(ch)}, on iOS ` +
        `idb types it as a key press. Refused on both platforms before anything was sent. ${controlCharRemedy(ch)}`,
      typeable.note,
    ),
  );
}

export async function typeIntoFocused(adapter: DeviceAdapter, value: string): Promise<void> {
  assertTypeable(value, adapter.typeable);
  await adapter.typeText(value);
}
