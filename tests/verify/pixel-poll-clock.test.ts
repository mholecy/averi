import { PNG } from 'pngjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
// The real elapsed clock (util/clock.ts#monotonicNow), on a faked `performance` beside a faked Date whose readings lie
// far from it (helpers/elapsed-clock.ts): a reader of the poll's deadline on the wall clock would be out of time at once.
vi.unmock('../../src/util/clock.js');
import { Verifier } from '../../src/verify/assert.js';
import { FakeAdapter, node, resetLayout, screen } from '../helpers/fake.js';

// A115: the pixel poll's deadline is pollTree's, on the elapsed clock, and its readers — the poll's own out-of-time
// check (verify/pixel-poll.ts) and the stable capture's re-capture budget (verify/capture.ts#stableScreenshot) — read
// the same clock. A wall clock set back or forward during the poll changes nothing they decide.

const CARD = { x: 100, y: 200, width: 800, height: 100 };

const cardFake = (onCapture: () => void = () => {}): FakeAdapter => {
  resetLayout();
  const fake = new FakeAdapter({ detail: screen(node({ identifier: 'card', rect: { ...CARD } })) }, 'detail');
  const image = new PNG({ width: 1000, height: 320 });
  image.data.fill(253);
  for (let o = 3; o < image.data.length; o += 4) image.data[o] = 255;
  const shot = PNG.sync.write(image);
  const screenshot = fake.screenshot.bind(fake);
  fake.nextScreenshot = shot;
  fake.screenshot = async () => {
    onCapture();
    return screenshot();
  };
  return fake;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a colour assert on the elapsed clock', () => {
  it('measures a still card within its deadline: two captures, settled, the verdict the measure\'s', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(Date.UTC(2031, 0, 1));
    const result = await new Verifier(cardFake(), { pollMs: 500, timeoutMs: 3000 }).assert({ element: { id: 'card' }, color: { expected: '#FDFDFD' } });
    expect(result).toMatchObject({ pass: true });
  });

  it('a wall clock set back an hour, then forward a day, between its captures: the same verdict', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    let captures = 0;
    const stepping = cardFake(() => {
      captures++;
      vi.setSystemTime(Date.now() + (captures === 1 ? -3_600_000 : 86_400_000));
    });
    const result = await new Verifier(stepping, { pollMs: 500, timeoutMs: 3000 }).assert({ element: { id: 'card' }, color: { expected: '#FDFDFD' } });
    expect(result).toMatchObject({ pass: true });
  });
});
