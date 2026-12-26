import { defines, SetupError, unknownName } from '../flow/config.js';
import { unknownEnvironment } from '../flow/credentials.js';
import type { RunRequest } from '../flow/engine.js';
import type { ProjectConfig } from '../flow/load.js';

/**
 * Call before any adapter is resolved: on iOS that may be a WebDriverAgent build of minutes. The engine's own checks
 * come after the adapter, where a missing device would mask the typo.
 */
export function preflight(
  project: ProjectConfig,
  request: RunRequest | undefined,
  environment: string | undefined,
): void {
  const { cfg, env } = project;
  const envLine = unknownEnvironment(cfg, env, environment);
  const unknown = [
    ...(['state', 'flow'] as const).flatMap((kind) => {
      const name = request?.[kind];
      return name !== undefined && !defines(kind, name, cfg) ? [unknownName(kind, name, cfg)] : [];
    }),
    ...(envLine !== undefined ? [envLine] : []),
  ];
  if (unknown.length > 0) throw new SetupError(`${unknown.join('\n')}\nNothing was run on a device.`);
}
