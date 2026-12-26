import type { Platform } from '../adapters/types.js';
import { launchConsultsConfigActivity, type LaunchEntry } from '../flow/launch.js';
import { NO_CONFIG, OPTIONAL_CONFIG, REQUIRED_CONFIG, REQUIRED_CONFIG_AND_ENV } from '../flow/tool-config.js';

/**
 * Android has no setting to read here. On iOS every device tool reads the tree source: without it the registry would
 * bind a second adapter of the default kind. docs/adr/0032
 */
const onIos = (p: Platform) => (p === 'ios' ? OPTIONAL_CONFIG : NO_CONFIG);

export const TOOL_CONFIG = {
  install_app: (call: { platform: Platform; path: string | undefined }) => (call.path === undefined ? REQUIRED_CONFIG : onIos(call.platform)),
  launch_app: (call: Omit<LaunchEntry, 'appId'>) => (launchConsultsConfigActivity(call) ? OPTIONAL_CONFIG : onIos(call.platform)),
  terminate_app: onIos,
  open_deep_link: onIos,
  screenshot: onIos,
  ui_snapshot: onIos,
  tap: onIos,
  type_text: onIos,
  scroll_until: onIos,
  swipe: onIos,
  press_key: onIos,
  get_logs: onIos,
  // Android too: the health line asks about the app averi.yaml names.
  assert: () => OPTIONAL_CONFIG,
  ensure_state: () => REQUIRED_CONFIG_AND_ENV,
  run_flow: () => REQUIRED_CONFIG_AND_ENV,
  verify: () => REQUIRED_CONFIG_AND_ENV,
} as const;
