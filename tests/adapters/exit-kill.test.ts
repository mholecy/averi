import { describe, expect, it } from 'vitest';
import { childGone, killLiveChildren, killOnExit } from '../../src/adapters/exit-kill.js';

function child(fails = false) {
  const signals: string[] = [];
  return {
    signals,
    kill(signal: NodeJS.Signals) {
      signals.push(signal);
      if (fails) throw new Error('kill EPERM');
      return true;
    },
  };
}

describe('the children killed when the process exits', () => {
  it('one whose kill throws does not spare the next', () => {
    const [refusing, next] = [child(true), child()];
    killOnExit(refusing);
    killOnExit(next);
    killLiveChildren();
    expect([refusing.signals, next.signals]).toEqual([['SIGKILL'], ['SIGKILL']]);
  });

  it('one that is gone is not killed, and none is killed twice', () => {
    const [gone, live] = [child(), child()];
    killOnExit(gone);
    killOnExit(live);
    childGone(gone);
    killLiveChildren();
    killLiveChildren();
    expect([gone.signals, live.signals]).toEqual([[], ['SIGKILL']]);
  });

  it('all share one exit hook', () => {
    killOnExit(child());
    killOnExit(child());
    expect(process.listeners('exit').filter((l) => l === killLiveChildren)).toHaveLength(1);
    killLiveChildren();
  });
});
