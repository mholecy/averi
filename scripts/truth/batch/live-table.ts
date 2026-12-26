import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { firstLineOf, messageOf } from './words.js';

export interface LiveSelection {
  platform: 'ios' | 'android';
  app: string;
  groups: readonly string[];
  only?: readonly string[];
}

export const DEFAULT_GROUPS: readonly string[] = ['forms'];

export interface LiveCases {
  selectCases(s: LiveSelection): Promise<readonly { id: string; sources?: readonly string[] }[]>;
  catalogOf(): Promise<{ cells: readonly { id: string }[] }>;
}

export type LiveTable = () => Promise<LiveCases>;

/** A dynamic import of the checkout under test's own table: a static one would load this module's tree's. */
export const liveTableOf =
  (repo: string): LiveTable =>
  async () =>
    (await import(pathToFileURL(join(resolve(repo), 'scripts/truth/live-cases.ts')).href)) as LiveCases;

export const unreadLive = (e: unknown): string => `main's live cases could not be read: ${firstLineOf(messageOf(e))}`;

export async function loadTable(table: LiveTable): Promise<{ live: LiveCases } | { why: string }> {
  try {
    return { live: await table() };
  } catch (e) {
    return { why: unreadLive(e) };
  }
}
