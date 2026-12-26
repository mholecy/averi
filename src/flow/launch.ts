import type { DeviceAdapter, LaunchIntent, Platform } from '../adapters/types.js';
import { appHolderText, heldReadAdvice } from '../interact/app-holder-text.js';
import { endingWith } from '../util/error-message.js';
import type { AveriConfig } from './config.js';

/** Owned by the caller, not the module: module state would be shared by every server in the process. */
export class EngineSession {
  #clearStateCount = 0;

  get clearStateCount(): number {
    return this.#clearStateCount;
  }

  recordClearState(): number {
    return ++this.#clearStateCount;
  }
}

export interface LaunchEntry {
  platform: Platform;
  appId: string;
  activity?: string;
  intent?: LaunchIntent;
}

export function launchConsultsConfigActivity({ platform, activity, intent }: Omit<LaunchEntry, 'appId'>): boolean {
  return platform === 'android' && activity === undefined && intent === undefined;
}

/**
 * An intent without an activity does not get the config's activity: that would force it onto the launcher, and the
 * adapter scopes it to the package instead (adapters/android.ts#AndroidAdapter.launch).
 */
export function resolveLaunchActivity(cfg: AveriConfig | undefined, entry: LaunchEntry): string | undefined {
  if (!launchConsultsConfigActivity(entry)) return entry.activity;
  const android = cfg?.app.android;
  return android?.package === entry.appId ? android.activity : undefined;
}

export type LaunchRequest = Omit<LaunchEntry, 'platform'> & { clearState?: boolean };

export interface Launched {
  /** The app id, and the last path segment of the activity actually used. */
  app: string;
  note?: string;
  readAdvice?: string;
  wiped?: string;
}

const wipeSentence = (count: number): string =>
  'app state wiped (data container deleted) — anything the app persisted, ' +
  `a device registration included, is gone (${count} this session)`;

export const WIPE_LABEL = '⚠ clearState';

const endingWithWipe = (failure: unknown, wiped: string): unknown => endingWith(failure, `${WIPE_LABEL}: ${wiped}`);

export async function launchApp(
  adapter: DeviceAdapter,
  cfg: AveriConfig | undefined,
  session: EngineSession,
  { appId, activity: named, intent, clearState }: LaunchRequest,
  wipedThenFailed = endingWithWipe,
): Promise<Launched> {
  const activity = resolveLaunchActivity(cfg, { platform: adapter.platform, appId, activity: named, intent });
  let wiped: string | undefined;
  const onWiped = (): void => {
    wiped = wipeSentence(session.recordClearState());
  };
  const answer = await adapter.launch(appId, { clearState, activity, intent, onWiped }).catch((e: unknown) => {
    throw wiped === undefined ? e : wipedThenFailed(e, wiped);
  });
  return {
    app: appId + (activity === undefined ? '' : `/${activity.split('/').pop()}`),
    note: appHolderText({ app: appId }, answer),
    readAdvice: heldReadAdvice(answer),
    wiped,
  };
}

export const launchedLine = ({ app, wiped }: Launched, platform?: Platform): string =>
  app + (platform === undefined ? '' : ` on ${platform}`) + (wiped === undefined ? '' : ' (state cleared)');
