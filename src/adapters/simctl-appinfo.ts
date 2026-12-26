/**
 * The output is an old-style (OpenStep) plist. Top-level keys only: a nested dictionary, such as an extension's,
 * carries the same keys.
 */
export function appInfoNames(stdout: string): string[] {
  const entries = topLevelEntries(stdout);
  const names: string[] = [];
  for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
    const name = scalar(entries.get(key))?.trim();
    if (name !== undefined && name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

export interface AppBinary {
  path?: string;
  executable?: string;
}

export function appInfoBundle(stdout: string): AppBinary {
  const entries = topLevelEntries(stdout);
  return { path: scalar(entries.get('Path')), executable: scalar(entries.get('CFBundleExecutable')) };
}

function scalar(value: string | undefined): string | undefined {
  if (value === undefined || value.startsWith('{') || value.startsWith('(')) return undefined;
  return unquote(value);
}

/** Raw values. A `;` or a brace inside quotes is text. */
function topLevelEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  let depth = 0;
  let inQuote = false;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuote) {
      if (c === '\\') i++;
      else if (c === '"') inQuote = false;
      continue;
    }
    if (c === '"') inQuote = true;
    else if (c === '{') {
      depth++;
      if (depth === 1) start = i + 1;
    } else if (c === '}') depth--;
    else if (c === ';' && depth === 1) {
      const m = /^\s*("(?:[^"\\]|\\.)*"|[^\s=]+)\s*=\s*([\s\S]*?)\s*$/.exec(text.slice(start, i));
      if (m !== null && !entries.has(unquote(m[1]))) entries.set(unquote(m[1]), m[2]);
      start = i + 1;
    }
  }
  return entries;
}

function unquote(value: string): string {
  if (!value.startsWith('"')) return value;
  return value.slice(1, -1).replace(/\\(U[0-9a-fA-F]{4}|.)/g, (_, esc: string) => {
    if (esc.length === 5) return String.fromCharCode(parseInt(esc.slice(1), 16));
    return esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
  });
}
