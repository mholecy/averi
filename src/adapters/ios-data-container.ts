/**
 * simctl has no `pm clear`. The standard folders are made again because an app may write into Documents/ without
 * creating it, and fails when it is gone.
 * docs/adr/0047-ios-clear-state-leaves-a-fresh-installs-folders.md
 */
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { escapeRegExp } from '../util/regex.js';

export const FRESH_CONTAINER_DIRS = ['Documents', 'Library/Caches', 'Library/Preferences', 'SystemData', 'tmp'] as const;

/** The container manager's record of the container, not the app's data. */
export const CONTAINER_METADATA = '.com.apple.mobile_container_manager.metadata.plist';

/** The guard before a recursive delete. Case-insensitive, as APFS compares paths. */
export function isAppDataContainer(path: string, udid: string): boolean {
  // Dot segments inside the path; the pattern's anchors refuse them at either end.
  if (/\/\.\.?\//.test(path)) return false;
  return new RegExp(`^/.*/${escapeRegExp(udid)}/data/Containers/Data/Application/[0-9A-Fa-f-]+/?$`, 'i').test(path);
}

export async function resetDataContainer(container: string): Promise<void> {
  for (const entry of await readdir(container)) {
    if (entry !== CONTAINER_METADATA) await rm(join(container, entry), { recursive: true, force: true });
  }
  for (const dir of FRESH_CONTAINER_DIRS) await mkdir(join(container, dir), { recursive: true });
}
