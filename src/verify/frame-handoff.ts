import type { Look } from '../ui-tree/look.js';
import { HANDOFF_MAX_AGE_MS, type LastCapture, type ReadHandOff } from '../ui-tree/read-handoff.js';
import { monotonicNow } from '../util/clock.js';
import type { Frame, TreeFrame } from './capture.js';

export type StillFrame = TreeFrame & { stability: 'settled'; settledOver: 'screen' };

export interface SharedRound {
  readonly look: Look;
  readonly frame: StillFrame;
}

/** docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md */
export class FrameHandOff {
  private kept: { frame: StillFrame; look: Look | undefined; capture: LastCapture } | undefined;

  constructor(private readonly handOff: ReadHandOff) {}

  /** `look` is undefined when the frame is not proven to show what that tree listed: then no assert may pass on it. */
  keep(frame: StillFrame, look: Look | undefined): void {
    const capture = this.handOff.lastCapture;
    this.kept = capture === undefined ? undefined : { frame, look, capture };
  }

  round(): SharedRound | undefined {
    const kept = this.eligible();
    return kept?.look === undefined ? undefined : { look: kept.look, frame: kept.frame };
  }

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
