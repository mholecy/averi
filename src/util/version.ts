import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * package.json lies outside the TypeScript root, so it cannot be imported. The relative path holds from src/util/ and
 * dist/util/ alike.
 */
export async function packageVersion(): Promise<string> {
  const path = fileURLToPath(new URL('../../package.json', import.meta.url));
  const parsed = JSON.parse(await readFile(path, 'utf8')) as { version?: unknown };
  if (typeof parsed.version !== 'string') {
    throw new Error(`No version string in ${path}`);
  }
  return parsed.version;
}
