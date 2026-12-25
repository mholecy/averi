import { describe, expect, it } from 'vitest';
import { selectCases } from '../../scripts/truth/live-cases.js';
import { judgeStrokePressed, pressedCases, STROKE_PRESSED } from '../../scripts/truth/live-pressed.js';
import type { LabState, ProbeEvent } from '../../scripts/truth/schema.js';

// The pressed cases (scripts/truth/live-pressed.ts, backlog D89): scroll_until for a row no cell has, its strokes sent
// before any read over a clickable — what the app logged pressed between the launch and the read after the call.

const state = (events: ProbeEvent[]): LabState =>
  ({ cell: 'card-tall', ready: true, screen: { x: 0, y: 0, width: 1080, height: 2220 }, scale: 1, frames: {}, events: events.map((e) => ({ ...e, at: 0 })) }) as LabState;
const launched = state([]);
const EXHAUSTED = 'ERROR scroll_until id:"lab.card-tall.absent" failed after 2 swipes — the content is exhausted: the last 2, swiping down, did not change the screen.';
const VISIBLE = 'Element id:"lab.card-tall.absent" visible after 0 swipes. Rect {"x":0,"y":0,"width":10,"height":10}';
const SCREEN_BOX = { path: 'screen-box' } as const;

describe('judgeStrokePressed', () => {
  it('a tap the strokes fired is MISMATCH stroke-pressed, its touches and the swipes said', () => {
    const v = judgeStrokePressed(SCREEN_BOX, [EXHAUSTED], state([{ kind: 'touch', tag: '540,1665' }, { kind: 'tap', tag: 'T' }, { kind: 'touch', tag: '540,1665' }, { kind: 'tap', tag: 'T' }]), launched);
    expect(v).toMatchObject({ outcome: 'MISMATCH', cls: 'stroke-pressed' });
    expect(v.why).toContain('screen-box: the strokes pressed tap T, tap T — 2 touch(es) at (540,1665) (540,1665), 2 swipe(s) said');
  });

  it('a layer dismissed is pressed too', () => {
    expect(judgeStrokePressed(SCREEN_BOX, [EXHAUSTED], state([{ kind: 'touch', tag: '1,2' }, { kind: 'dismissed', tag: 'sheet' }]), launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'stroke-pressed' });
  });

  it('touches alone, or another event (a focus, a phase), press nothing: ok, the touches said', () => {
    const v = judgeStrokePressed(SCREEN_BOX, [EXHAUSTED], state([{ kind: 'touch', tag: '540,1665' }, { kind: 'focus', tag: '' }, { kind: 'phase', tag: 'home' }]), launched);
    expect(v).toMatchObject({ outcome: 'ok' });
    expect(v.why).toContain('nothing pressed — 1 touch(es) at (540,1665), 2 swipe(s) said');
  });

  it('only what was logged after the launch counts', () => {
    const before = state([{ kind: 'tap', tag: 'T' }]);
    expect(judgeStrokePressed(SCREEN_BOX, [EXHAUSTED], before, before).outcome).toBe('ok');
  });

  it('the absent row claimed visible is MISMATCH stop-claim', () => {
    expect(judgeStrokePressed(SCREEN_BOX, [VISIBLE], launched, launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'stop-claim' });
  });

  it('a target the cell has, asked fully, claimed visible: no stop-claim here; a tap its strokes fired is stroke-pressed', () => {
    const ask = { path: 'read-untold', fully: 'C' } as const;
    expect(judgeStrokePressed(ask, [VISIBLE], launched, launched).outcome).toBe('ok');
    expect(judgeStrokePressed(ask, [VISIBLE], state([{ kind: 'tap', tag: 'C' }]), launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'stroke-pressed' });
  });
});

describe('the pressed cases', () => {
  it('one scroll_until per row of the table on the platform, for the absent row, the row\'s direction', () => {
    for (const platform of ['android', 'ios'] as const) {
      expect(pressedCases(platform).filter((c) => !c.id.includes('.fully.')).map((c) => [c.id, c.calls])).toEqual(
        STROKE_PRESSED.filter((a) => a.fully === undefined).filter((a) => a.platforms === undefined || a.platforms.includes(platform)).map((a) => [`pressed:${a.cell}.${a.direction}`, [{ tool: 'scroll_until', args: { selector: `id:"lab.${a.cell}.absent"`, direction: a.direction } }]]),
      );
    }
  });

  it('a row with `fully` asks the cell\'s own target, fully: true', () => {
    expect(pressedCases('android').filter((c) => c.id.includes('.fully.')).map((c) => [c.id, c.calls])).toEqual([
      ['pressed:dialog-carousel-lazy.C.fully.down', [{ tool: 'scroll_until', args: { selector: 'id:"lab.dialog-carousel-lazy.C"', direction: 'down', fully: true } }]],
    ]);
  });

  it('names the strokes the hook logged', () => {
    const c = pressedCases('android').find((x) => x.id === 'pressed:card-tall.up')!;
    const v = c.judge(launched, [EXHAUSTED], 'uiautomator', launched, [launched], { swipes: [{ from: { x: 540, y: 444 }, to: { x: 540, y: 1776 }, dropped: false }] });
    expect(v.why).toContain('2 swipe(s) said, drawn (540,444)→(540,1776)');
  });

  it('judged on the state read after the call', () => {
    const c = pressedCases('android').find((x) => x.id === 'pressed:card-tall.down')!;
    const pressed = state([{ kind: 'touch', tag: '540,1665' }, { kind: 'tap', tag: 'T' }]);
    expect(c.judge(pressed, [EXHAUSTED], 'uiautomator', launched, []).outcome).toBe('MISMATCH');
    expect(c.judge(launched, [EXHAUSTED], 'uiautomator', launched, []).outcome).toBe('ok');
  });

  it('in the pressed group alone, per platform, `--cells` narrowing them', async () => {
    const ids = async (platform: 'android' | 'ios', groups: string[], onlyCells?: string[]) =>
      (await selectCases({ platform, app: 'native', groups, ...(onlyCells !== undefined && { onlyCells }) })).filter((c) => c.id.startsWith('pressed:')).map((c) => `${c.group} ${c.id}`);
    expect(await ids('android', ['pressed'])).toEqual(['pressed pressed:open.up', 'pressed pressed:card-tall.down', 'pressed pressed:card-tall.up', 'pressed pressed:dialog-carousel-cut.down', 'pressed pressed:dialog-carousel-lazy.down', 'pressed pressed:dialog-carousel-lazy.C.fully.down']);
    expect(await ids('ios', ['pressed'])).toEqual(['pressed pressed:open.down', 'pressed pressed:card-tall.down', 'pressed pressed:card-tall.up']);
    expect(await ids('android', ['visibility', 'forms', 'carousel'])).toEqual([]);
    expect(await ids('android', ['pressed'], ['card-tall'])).toEqual(['pressed pressed:card-tall.down', 'pressed pressed:card-tall.up']);
  });
});
