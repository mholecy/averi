import { expect } from 'vitest';
import { FlowError, type TraceEntry } from '../../src/flow/engine.js';
import type { FakeAdapter } from './fake.js';

export const failure = async (run: Promise<unknown>): Promise<FlowError> => {
  const e = await run.then(
    () => expect.unreachable('expected the call to fail'),
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(FlowError);
  return e as FlowError;
};

export const actions = (trace: TraceEntry[]) => trace.map((t) => t.action);
export const clearStateLaunches = (fake: FakeAdapter) => fake.launches.filter((l) => l.clearState === true);
