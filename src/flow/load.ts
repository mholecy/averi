import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Platform } from '../adapters/types.js';
import { inertKeyboardDismissNote, parseConfig, type AveriConfig } from './config.js';
import { VARIABLE_NAME, type EnvValues } from './credentials.js';
import { readFailure } from '../util/read-failure.js';

export interface ProjectConfig {
  cfg: AveriConfig;
  env: EnvValues;
}

/** Relative to the config file, not the working directory. */
function resolveBuildPaths(cfg: AveriConfig, configPath: string): AveriConfig {
  const dir = configDir(configPath);
  const app = { ...cfg.app };
  if (app.android?.apk !== undefined) {
    app.android = { ...app.android, apk: resolve(dir, app.android.apk) };
  }
  if (app.ios?.app !== undefined) {
    app.ios = { ...app.ios, app: resolve(dir, app.ios.app) };
  }
  return { ...cfg, app };
}

export function configDir(configPath: string): string {
  return dirname(resolve(configPath));
}

export async function loadConfig(path: string): Promise<AveriConfig> {
  return loaded(path, parseConfig(await readProjectFile(path), path));
}

async function readProjectFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (isMissing(err)) throw err;
    throw new Error(`Cannot read ${path}: ${readFailure(err)}`, { cause: err });
  }
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

async function readProjectFileOr<T>(path: string, fallback: T): Promise<string | T> {
  try {
    return await readProjectFile(path);
  } catch (err) {
    if (isMissing(err)) return fallback;
    throw err;
  }
}

function loaded(path: string, cfg: AveriConfig): AveriConfig {
  const note = inertKeyboardDismissNote(cfg);
  if (note !== undefined && !noted.has(`${path}\n${note}`)) {
    noted.add(`${path}\n${note}`);
    console.error(`averi: ${path}: ${note}`);
  }
  return resolveBuildPaths(cfg, path);
}

const noted = new Set<string>();

export const projectConfigPath = (configPath?: string): string => resolve(configPath ?? 'averi.yaml');

/** What it loaded is said on stderr: stdout is the MCP transport. */
export async function loadProjectConfig(configPath?: string): Promise<ProjectConfig> {
  const path = projectConfigPath(configPath);
  const { env, contributed } = await envBeside(path, process.env);
  const changed = announce(path, contributed);
  if (changed.length > 0) console.error(`averi: loaded ${changed.join(', ')} from .env.averi`);
  return { cfg: await loadConfig(path), env };
}

/** `cfg`: the call's own, when it has read averi.yaml already. */
export async function loadProjectIfPresent(configPath?: string, cfg?: AveriConfig): Promise<ProjectConfig | undefined> {
  const path = projectConfigPath(configPath);
  const present = cfg ?? (await loadConfigIfPresent(path));
  return present && { cfg: present, env: (await envBeside(path, process.env)).env };
}

/** The names whose value changed since the last announcement for this config. */
function announce(configPath: string, contributed: Readonly<Record<string, string>>): string[] {
  const last = announced.get(configPath) ?? {};
  const changed = Object.keys(contributed).filter((name) => last[name] !== contributed[name]);
  if (changed.length > 0) announced.set(configPath, { ...contributed });
  return changed;
}

const announced = new Map<string, Record<string, string>>();

export function appBuildPath(cfg: AveriConfig | undefined, platform: Platform): string {
  const path = platform === 'android' ? cfg?.app.android?.apk : cfg?.app.ios?.app;
  if (path === undefined) throw new Error(`No path given and averi.yaml has no app.${platform} build path`);
  return path;
}

/**
 * Only a MISSING file is undefined; an invalid one throws, or the setting the caller came for would be lost silently.
 */
export async function loadConfigIfPresent(path: string): Promise<AveriConfig | undefined> {
  const raw = await readProjectFileOr(path, undefined);
  return raw === undefined ? undefined : loaded(path, parseConfig(raw, path));
}

/**
 * The process environment wins over the file. The file is read on every load and never written into process.env, so an
 * edited or removed name takes effect at the next call and no child process inherits it.
 */
export async function envBeside(
  configPath: string,
  processEnv: EnvValues,
): Promise<{ env: EnvValues; contributed: Readonly<Record<string, string>> }> {
  const envPath = join(configDir(configPath), '.env.averi');
  const fromFile = parseEnvFile(await readEnvFile(envPath));
  // Null-prototype: a `__proto__=` line is a name like any other.
  const contributed: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(fromFile)) {
    // Own names only: `constructor` is every object's, not a shadowing export.
    if (!Object.hasOwn(processEnv, name) || processEnv[name] === undefined) contributed[name] = value;
  }
  return { env: Object.freeze({ ...processEnv, ...contributed }), contributed: Object.freeze(contributed) };
}

const readEnvFile = (envPath: string): Promise<string> => readProjectFileOr(envPath, '');

const ENV_LINE = new RegExp(`^\\s*(?:export\\s+)?(${VARIABLE_NAME.source})\\s*=\\s*(.*?)\\s*$`);

function parseEnvFile(raw: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const line of raw.split('\n')) {
    const m = line.match(ENV_LINE);
    if (!m || line.trimStart().startsWith('#')) continue;
    const [, name, rawValue] = m;
    out[name] = rawValue.replace(/^(['"])(.*?)\1(?:\s+#.*|#.*(?<!\1))?$/, '$2');
  }
  return out;
}
