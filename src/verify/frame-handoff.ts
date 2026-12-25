import type { Look } from '../ui-tree/look.js';
import { HANDOFF_MAX_AGE_MS, type LastCapture, type ReadHandOff } from '../ui-tree/read-handoff.js';
import { monotonicNow } from '../util/clock.js';
import type { Frame, TreeFrame } from './capture.js';

/** A frame whose whole screen held still. */
export type StillFrame = TreeFrame & { stability: 'settled'; settledOver: 'screen' };

/** A pixel round another pixel assert may pass on: its frame and the look (tree and keyboard reading) that frame was captured against. */
export interface SharedRound {
  readonly look: Look;
  readonly frame: StillFrame;
}

/**
 * The settled frame the last passing pixel assert rested on, for the next pixel assert to pass on and for a `verify`
 * leg to return (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md, amendment A250).
 * One per Verifier. It stands beside ReadHandOff because its frame and look are verify/'s, and asks that one whether
 * anything has touched the screen since: a tree read, an action or another capture drops it. It is at most
 * HANDOFF_MAX_AGE_MS old, counted from its last capture's end; a pass on it leaves it kept and never extends that.
 */
export class FrameHandOff {
  private kept: { frame: StillFrame; look: Look | undefined; capture: LastCapture } | undefined;

  constructor(private readonly handOff: ReadHandOff) {}

  /**
   * Keep `frame`, the last capture's, settled over the whole screen. `look`: the look it was captured against, or
   * undefined when the frame is not proven to show what that tree listed (verify/pixel-poll.ts#pollPixels) — then the
   * frame is a picture only, and no assert may pass on it.
   */
  keep(frame: StillFrame, look: Look | undefined): void {
    const capture = this.handOff.lastCapture;
    this.kept = capture === undefined ? undefined : { frame, look, capture };
  }

  /** The round the next pixel assert may pass on. What it may decide is pixel-poll.ts#pollPixels' rule: a pass, nothing else. */
  round(): SharedRound | undefined {
    const kept = this.eligible();
    return kept?.look === undefined ? undefined : { look: kept.look, frame: kept.frame };
  }

  /** The frame as a picture of the screen, without its tree. */
  picture(): Frame | undefined {
    const kept = this.eligible();
    if (kept === undefined) return undefined;
    const { measured: _, ...picture } = kept.frame;
    return picture;
  }

  private eligible(): typeof this.kept {
    const { kept } = this;
    if (kept === undefined || kept.capture !== this.handOff.lastCapture) return undefined;
    return monotonicNow() - kept.capture.endedAt > HANDOFF_MAX_AGE_MS ? undefined : kept;
  }
}
