import { describe, expect, it } from 'vitest';
import { leftovers } from './temp-root.js';

// tests/setup/temp-root.ts: what a run may leave in its temporary root — the fixed-name caches and the toolchains' own
// folders — and everything else, which the run's teardown names and fails on (A131).

describe('leftovers — what a run left in its temporary root that nothing allows', () => {
  it('the fixed-name caches, the WDA logs and the toolchains\' folders are allowed', () => {
    expect(
      leftovers([
        'averi-ocr-bin',
        'averi-golden-ocr-probe',
        'averi-wda-AAAA-1111.log',
        'averi-wda-BUILD-FAIL-1.log',
        'tsx-502',
        'node-compile-cache',
        'TemporaryDirectory.26r06u',
      ]),
    ).toEqual([]);
  });

  it('what a test made and did not remove is named, in order', () => {
    expect(
      leftovers([
        'averi-wda-test-05rf31',
        'averi-ocr-bin',
        'averi-differential-4242',
        'averi-live-4243',
        'averi-device-sh-Ab12Cd',
        'averi-baseline-Ab12Cd',
        'batch-Ab12Cd',
      ]),
    ).toEqual(['averi-wda-test-05rf31', 'averi-differential-4242', 'averi-live-4243', 'averi-device-sh-Ab12Cd', 'averi-baseline-Ab12Cd', 'batch-Ab12Cd']);
  });

  it('only the exact names: a cache\'s name inside a longer one, or a log that is not a WDA log, is a leftover', () => {
    expect(
      leftovers(['averi-ocr-bin-old', 'x-averi-golden-ocr-probe', 'averi-wda-test-abc', 'averi-wda-.log', 'averi-wda-AAAA.txt', 'node-compile-cache2', 'tsx-', 'TemporaryDirectory']),
    ).toEqual(['averi-ocr-bin-old', 'x-averi-golden-ocr-probe', 'averi-wda-test-abc', 'averi-wda-.log', 'averi-wda-AAAA.txt', 'node-compile-cache2', 'tsx-', 'TemporaryDirectory']);
  });
});
