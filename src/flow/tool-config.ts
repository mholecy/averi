import type { Platform } from '../adapters/types.js';
import type { IosTreeSourceSetting } from '../adapters/ios-node.js';
import type { KeyboardDismissal } from '../interact/keyboard.js';
import { keyboardDismissals, type AveriConfig } from './config.js';
import type { EnvValues } from './credentials.js';
import { loadConfig, loadConfigIfPresent, loadProjectConfig, projectConfigPath, type ProjectConfig } from './load.js';

/** `optional` tolerates a missing averi.yaml, never an invalid one. */
export type ConfigPolicy =
  | { readonly config: 'none' }
  | { readonly config: 'optional' }
  | { readonly config: 'required'; readonly env: boolean };

export const NO_CONFIG = { config: 'none' } as const satisfies ConfigPolicy;
export const OPTIONAL_CONFIG = { config: 'optional' } as const satisfies ConfigPolicy;
export const REQUIRED_CONFIG = { config: 'required', env: false } as const satisfies ConfigPolicy;
export const REQUIRED_CONFIG_AND_ENV = { config: 'required', env: true } as const satisfies ConfigPolicy;

interface MaybeConfig {
  cfg: AveriConfig | undefined;
  env: EnvValues | undefined;
}

export function loadForCall(policy: typeof REQUIRED_CONFIG_AND_ENV, configPath?: string): Promise<ProjectConfig>;
export function loadForCall(policy: typeof REQUIRED_CONFIG, configPath?: string): Promise<{ cfg: AveriConfig; env: undefined }>;
export function loadForCall(policy: ConfigPolicy, configPath?: string): Promise<MaybeConfig>;
export async function loadForCall(policy: ConfigPolicy, configPath?: string): Promise<MaybeConfig> {
  switch (policy.config) {
    case 'none':
      return { cfg: undefined, env: undefined };
    case 'optional':
      return { cfg: await loadConfigIfPresent(projectConfigPath(configPath)), env: undefined };
    case 'required':
      return policy.env ? loadProjectConfig(configPath) : { cfg: await loadConfig(projectConfigPath(configPath)), env: undefined };
  }
}

export interface IosToolSettings {
  /** Undefined: the registry's default. */
  treeSource: IosTreeSourceSetting | undefined;
  /** Undefined: a covered target is refused. */
  dismissals: readonly KeyboardDismissal[] | undefined;
}

export function iosToolSettings(cfg: AveriConfig | undefined, platform: Platform): IosToolSettings {
  if (platform === 'android') return { treeSource: undefined, dismissals: undefined };
  return { treeSource: cfg?.app.ios?.treeSource, dismissals: keyboardDismissals(cfg) };
}
