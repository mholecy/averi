import { type FocusRead, type HomeRead, type LabDevice, pause as realPause, withMeasuredPanel } from './lab-device.js';
import { type PreDragged, type PreDragLab, preDragOrSkip, type SwipeEntry, type SwipeHook } from './live-carousel.js';
import { type Call, type Case, type CaseRecord, judged, LATE_READ_MS, noFirstState, wantsLateRead } from './live-cases.js';
import { chooserInFront, type FocusReads } from './live-chooser.js';
import { dockedGboard, type Source } from './live-forms.js';
import type { LiveVerdict } from './live-visibility.js';
import { isError } from './replies.js';
import { labSelector, type LabState } from './schema.js';

/**
 * A failure of the harness itself throws out of here and stops the run; a failed tool call is a reply
 * (replies.ts#callReply).
 */

export type CaseLab = (LabDevice & { readonly platform: 'ios' }) | (LabDevice & PreDragLab & FocusLab & { readonly platform: 'android'; guard(): Promise<unknown>; imeTouchable(): Promise<string>; gboardMode(): Promise<string> });

export interface FocusLab {
  focus(): Promise<FocusRead>;
  toLauncher(): Promise<HomeRead>;
  back(): Promise<void>;
}

export interface CaseRig {
  lab: CaseLab;
  callTool(call: Call, config: string): Promise<string>;
  configFor(source: Source, c: Case): Promise<string>;
  swipes: Pick<SwipeHook, 'arm' | 'disarm'>;
  keepShot?(name: string, png: Buffer): Promise<void>;
  note?(line: string): void;
  pause?(ms: number): Promise<unknown>;
  now?(): number;
}

export interface CaseRun {
  record: CaseRecord;
  verdict: LiveVerdict;
}

const WRITE_SETTLE_MS = 800;

function caseRecord(source: Source, c: Case, reads: Omit<CaseRecord, 'source' | 'id'>): CaseRecord {
  const { skip, replies, launched, after, state, late, warmUpError, preDrag, swipes, focus } = reads;
  return {
    source,
    id: c.id,
    ...(skip !== undefined && { skip }),
    replies,
    ...(launched !== undefined && { launched }),
    after,
    state,
    ...(late !== undefined && { late }),
    ...(warmUpError !== undefined && { warmUpError }),
    ...(preDrag !== undefined && { preDrag }),
    ...(swipes !== undefined && { swipes }),
    ...(focus !== undefined && { focus }),
  };
}

export async function runCase(c: Case, source: Source, rig: CaseRig): Promise<CaseRun> {
  const { lab, pause = realPause, now = Date.now, note = () => undefined } = rig;
  // A mode that could not be read fails open: the case runs.
  if (c.floatingGboard === true && lab.platform === 'android') {
    const read = await lab.gboardMode().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    if (typeof read !== 'string') note(`${source} ${c.id}: Gboard's mode not read (${read.error.split('\n')[0]}), the case run as before`);
    const docked = dockedGboard(read);
    if (docked !== undefined) return { verdict: docked, record: caseRecord(source, c, { skip: docked.why, replies: [], after: [], state: undefined }) };
  }
  // Binds the tree source first, so that an entry probe timed from the launch reads the bare screen.
  const warm = c.warmUp === true ? await rig.callTool({ tool: 'ui_snapshot', args: { filter: labSelector(c.cell, 'home') } }, await rig.configFor(source, c)) : undefined;
  const warmUpError = isError(warm) ? warm : undefined;
  if (warmUpError !== undefined) note(`${source} ${c.id} warm-up failed: ${warmUpError.split('\n')[0]}`);
  let launched = await lab.launch(c.cell);
  const skip = (why: string): CaseRun => ({ verdict: { outcome: 'SKIP', why }, record: caseRecord(source, c, { skip: why, replies: [], launched, after: [], state: undefined, warmUpError }) });
  let preDragged: PreDragged | undefined;
  if (c.preDrag !== undefined) {
    const dragged = lab.platform === 'android' ? await preDragOrSkip(lab, launched, c.preDrag, pause) : { skip: "a pre-drag is the Android lab's only" };
    if ('skip' in dragged) return skip(dragged.skip);
    ({ preDrag: preDragged, launched } = dragged);
  }
  let home: HomeRead | undefined;
  if (c.fromLauncher === true) {
    if (lab.platform !== 'android') return skip("a start from the launcher is the Android lab's only");
    home = await lab.toLauncher();
  }
  // Its premise is the focus read before the calls (live-chooser.ts).
  const readsFocus = c.reads?.focus === true || c.fromLauncher === true;
  const focusLab = readsFocus && lab.platform === 'android' ? lab : undefined;
  if (readsFocus && focusLab === undefined) return skip("a focus read is the Android lab's only");
  if (c.keyboard && launched.keyboard?.visible !== true) return skip(lab.platform === 'ios' ? 'no soft keyboard at launch (the simulator saw HID typing; see IosLab.launch)' : 'no IME at launch');
  const panelLab = c.measuresPanel === true && lab.platform === 'android' ? lab : undefined;
  if (panelLab !== undefined) launched = await withMeasuredPanel(launched, panelLab, note);
  const before = focusLab === undefined ? undefined : await focusLab.focus();
  const between: FocusRead[] = [];
  const config = await rig.configFor(source, c);
  const replies: string[] = [];
  const after: (LabState | undefined)[] = [];
  let swipes: SwipeEntry[] | undefined;
  const declared = c.reads?.swipes;
  if (declared !== undefined) rig.swipes.arm(declared.drop, declared.shorten);
  try {
    for (const [i, call] of c.calls.entries()) {
      replies.push(await rig.callTool(call, config));
      if (c.reads?.betweenCalls === true && i < c.calls.length - 1) after.push(await lab.state());
      if (focusLab !== undefined && i < c.calls.length - 1) between.push(await focusLab.focus());
    }
  } finally {
    swipes = declared !== undefined ? rig.swipes.disarm() : undefined;
  }
  await pause(WRITE_SETTLE_MS);
  const stamped = (s: LabState | undefined) => (s === undefined ? s : { ...s, readAt: now() / 1000 });
  const read = stamped(await lab.state());
  // The judge holds this read to agree with the first (live-forms.ts#panelAfterCalls).
  const state = read !== undefined && panelLab !== undefined ? await withMeasuredPanel(read, panelLab, note) : read;
  const focus: FocusReads | undefined = focusLab === undefined ? undefined : { ...(home !== undefined && { home }), before: before!, between, after: await focusLab.focus() };
  let late: LabState | undefined;
  let verdict: LiveVerdict;
  if (state === undefined) {
    verdict = noFirstState(c.id);
  } else {
    const evidence = { source, replies, launched, after, state, swipes, focus };
    if (wantsLateRead(c, evidence)) {
      await pause(LATE_READ_MS);
      late = stamped(await lab.state());
    }
    verdict = judged(c, { ...evidence, late });
  }
  if (rig.keepShot !== undefined && verdict.outcome !== 'ok') await rig.keepShot(`${source}-${c.id}-${now()}.png`, await lab.screenshot());
  // A chooser left in front would lie over the next case.
  if (focusLab !== undefined && chooserInFront(focus!.after) !== undefined) {
    await focusLab.back();
    focus!.teardown = await focusLab.focus();
    const still = chooserInFront(focus!.teardown);
    if (still !== undefined) note(`${source} ${c.id}: the chooser is still in front after one BACK (${still})`);
  }
  return { verdict, record: caseRecord(source, c, { replies, launched, after, state, late, warmUpError, preDrag: preDragged, swipes, focus }) };
}
