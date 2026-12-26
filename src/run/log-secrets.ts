import type { AveriConfig } from '../flow/config.js';
import { configuredSecrets, redactSecrets } from '../flow/credentials.js';
import { loadProjectIfPresent, projectConfigPath, type ProjectConfig } from '../flow/load.js';
import { errorHeadline } from '../util/error-message.js';

/** `unread`: why it is not known what to hide. */
export type LogSecrets = { readonly values: ReadonlySet<string>; readonly unread?: undefined } | { readonly unread: string };

export const secretsOf = ({ cfg, env }: ProjectConfig): LogSecrets => ({ values: configuredSecrets(cfg, env) });

/** Never throws: a log is worth reading when the project's files are not readable. */
export async function readLogSecrets(configPath: string | undefined, cfg: AveriConfig | undefined): Promise<LogSecrets> {
  try {
    const project = await loadProjectIfPresent(configPath, cfg);
    if (project !== undefined) return secretsOf(project);
  } catch (e) {
    return { unread: errorHeadline(e).replace(/:$/, '') };
  }
  return configPath === undefined ? { values: new Set() } : { unread: `no file at ${projectConfigPath(configPath)}` };
}

export function redactedLog(lines: string[], secrets: LogSecrets): { lines: string[]; notRedacted?: string } {
  if (secrets.unread === undefined) return { lines: lines.map((line) => redactSecrets(line, secrets.values)) };
  const notRedacted = `[not redacted: the configured credentials could not be read (${secrets.unread}), so these lines may show them]`;
  return { lines, notRedacted };
}
