import type { AveriConfig } from '../flow/config.js';
import { configuredSecrets, redactSecrets } from '../flow/credentials.js';
import { loadProjectIfPresent, projectConfigPath, type ProjectConfig } from '../flow/load.js';
import { errorHeadline } from '../util/error-message.js';

/** `notRedacted`: the line a reply says instead, where it is not known what to hide. */
export type LogSecrets =
  | { readonly values: ReadonlySet<string>; readonly notRedacted?: undefined }
  | { readonly notRedacted: string };

export const secretsOf = ({ cfg, env }: ProjectConfig): LogSecrets => ({ values: configuredSecrets(cfg, env) });

/** Never throws: a log is worth reading when the project's files are not readable. */
export async function readLogSecrets(configPath: string | undefined, cfg: AveriConfig | undefined): Promise<LogSecrets> {
  try {
    const project = await loadProjectIfPresent(configPath, cfg);
    if (project !== undefined) return secretsOf(project);
  } catch (e) {
    const why = errorHeadline(e).replace(/:$/, '');
    return { notRedacted: `[not redacted: the configured credentials could not be read (${why}), so these lines may show them]` };
  }
  return { notRedacted: `[not redacted: no averi.yaml at ${projectConfigPath(configPath)}; pass the project's configPath if it has one]` };
}

export const redactedLog = (lines: string[], secrets: LogSecrets): string[] =>
  secrets.notRedacted === undefined ? lines.map((line) => redactSecrets(line, secrets.values)) : lines;
