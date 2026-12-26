import { readFileSync } from 'node:fs';
import type { LabState } from '../../scripts/truth/schema.js';

export interface LiveRecord {
  platform: 'ios' | 'android';
  app?: string;
  side: string;
  results: RecordedCase[];
}

export interface RecordedCase {
  source: string;
  id: string;
  skip?: string;
  replies: string[];
  launched: LabState;
  after?: (LabState | undefined)[];
  state: LabState;
  late?: LabState;
}

export const readLiveRecord = (file: string): LiveRecord =>
  JSON.parse(readFileSync(new URL(`../../docs/truth/live-records/${file}`, import.meta.url), 'utf8')) as LiveRecord;

export const recordedCase = (record: LiveRecord, source: string, id: string): RecordedCase =>
  record.results.find((r) => r.source === source && r.id === id)!;

export function withFieldValue(r: RecordedCase, tag: string, value: string): RecordedCase {
  const set = (s: LabState): LabState => ({ ...s, fields: { ...s.fields, [tag]: { ...s.fields?.[tag]!, value } } });
  return { ...r, state: set(r.state), ...(r.late !== undefined && { late: set(r.late) }) };
}

/** Raw `idb ui describe-all --json` while SwiftUI's ProgressView was up. */
export const idbSpinnerDescribeAll = (nested = false): string =>
  readFileSync(new URL(`../../docs/truth/live-records/ios-idb-held-no-spinner-describe-all${nested ? '-nested' : ''}-d30-1.json`, import.meta.url), 'utf8');

type IdbRaw = Record<string, unknown> & { children?: IdbRaw[] };

export const recordedSpinner = (nested = false): Record<string, unknown> => {
  const all = (els: IdbRaw[]): IdbRaw[] => els.flatMap((e) => [e, ...all(e.children ?? [])]);
  const spinner = all(JSON.parse(idbSpinnerDescribeAll(nested)) as IdbRaw[]).find((e) => e.type === 'GenericElement');
  if (spinner === undefined) throw new Error('the spinner record lists no GenericElement');
  const { children: _children, ...element } = spinner;
  return element;
};
