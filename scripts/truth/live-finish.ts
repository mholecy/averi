import { writeFile } from 'node:fs/promises';
import { errorMessage } from '../../src/util/error-message.js';
import type { DeviceLabel } from './device-state.js';
import type { RunRecord } from './live-cases.js';

/**
 * The record is written before any close: a dead device makes the closes throw. Every closer runs even then, or an open
 * registry keeps node alive.
 */

export interface Closer {
  name: string;
  close(): Promise<void>;
}

export interface Finish {
  record: RunRecord;
  recordPath?: string;
  deviceLabel?: () => DeviceLabel;
  closers: readonly Closer[];
  note: (line: string) => void;
}

export async function finishRun({ record, recordPath, deviceLabel, closers, note }: Finish): Promise<void> {
  if (deviceLabel !== undefined) record.deviceLabel = deviceLabel();
  let lost: unknown;
  let failed = false;
  if (recordPath !== undefined) {
    try {
      await writeFile(recordPath, JSON.stringify(record) + '\n');
    } catch (e) {
      failed = true;
      lost = e;
      note(`record: ${recordPath} not written — ${errorMessage(e)}`);
    }
  }
  for (const c of closers) {
    try {
      await c.close();
    } catch (e) {
      note(`close: ${c.name} failed — ${errorMessage(e)}`);
    }
  }
  if (failed) throw lost;
}
