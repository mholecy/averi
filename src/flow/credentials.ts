import { childSteps, defines, namesOf, SetupError, unknownLine, type AveriConfig, type Step } from './config.js';

export type EnvValues = Readonly<Record<string, string | undefined>>;

export interface ResolvedValue {
  value: string;
  /** Came from a credential or a `${VAR}`: register it for redaction. */
  secret: boolean;
}

export interface Credentials {
  readonly environment: string | undefined;
  readonly overriddenNames: readonly string[];
  /** Lazy: an unset variable fails only the run that uses it. */
  resolve(raw: string): ResolvedValue;
}

const NAME_CHARACTERS = 'A-Za-z0-9_';

export const VARIABLE_NAME = new RegExp(`[A-Za-z_][${NAME_CHARACTERS}]*`);

const VARIABLE = new RegExp(`^\\$\\{${VARIABLE_NAME.source}\\}`);

const VARIABLES = new RegExp(`\\$\\{(${VARIABLE_NAME.source})\\}`, 'g');

const NAME_LIKE = new RegExp(`^[${NAME_CHARACTERS}]*`);

interface SelectedEnvironment {
  name: string;
  source: 'requested' | 'AVERI_ENV' | 'defaultEnvironment';
}

/** Precedence, most specific first. */
function selectedEnvironment(
  cfg: AveriConfig,
  env: EnvValues,
  requested?: string,
): SelectedEnvironment | undefined {
  if (requested !== undefined) return { name: requested, source: 'requested' };
  if (env.AVERI_ENV !== undefined) return { name: env.AVERI_ENV, source: 'AVERI_ENV' };
  if (cfg.defaultEnvironment !== undefined) return { name: cfg.defaultEnvironment, source: 'defaultEnvironment' };
  return undefined;
}

const unknownSelected = (cfg: AveriConfig, selected: SelectedEnvironment): string =>
  unknownLine(
    `environment "${selected.name}" (from ${selected.source})`,
    'environment',
    Object.keys(namesOf('environment', cfg)),
  );

export function unknownEnvironment(cfg: AveriConfig, env: EnvValues, requested?: string): string | undefined {
  const selected = selectedEnvironment(cfg, env, requested);
  if (selected === undefined || defines('environment', selected.name, cfg)) return undefined;
  return unknownSelected(cfg, selected);
}

export function resolveCredentials(cfg: AveriConfig, env: EnvValues, requested?: string): Credentials {
  const selected = selectedEnvironment(cfg, env, requested);
  if (selected !== undefined && !defines('environment', selected.name, cfg)) {
    throw new SetupError(unknownSelected(cfg, selected));
  }
  return credentialsIn(cfg, env, selected?.name);
}

function templatesIn(cfg: AveriConfig, environment: string | undefined): Readonly<Record<string, string>> {
  return { ...cfg.credentials, ...(environment === undefined ? {} : cfg.environments?.[environment].credentials) };
}

function credentialsIn(cfg: AveriConfig, env: EnvValues, environment: string | undefined): Credentials {
  const templates = templatesIn(cfg, environment);
  const overriddenNames = Object.freeze(
    environment === undefined ? [] : Object.keys(cfg.environments?.[environment].credentials ?? {}),
  );

  const neededFor = (credential?: string): string =>
    credential ?
      ` (needed for credential "${credential}"` +
      `${environment === undefined ? '' : ` in environment "${environment}"`})`
    : '';

  /**
   * A secret is never empty: adapters type "" as a no-op, so the step would pass and the login fail a screen later. An
   * empty variable is refused even inside a longer template. A plain "" in a step is no secret and stays writable.
   */
  const emptyVariable = (variable: string, unset: boolean, credential?: string): SetupError =>
    // An exported variable wins over .env.averi, so an empty export shadows the file's value.
    new SetupError(
      unset ?
        `Environment variable ${variable} is not set${neededFor(credential)} — set it in .env.averi beside averi.yaml, or export it, and retry`
      : `Environment variable ${variable} is set but empty${neededFor(credential)} — give it a value in .env.averi beside averi.yaml, or export it with one; ` +
          'an empty variable exported in the shell or CI shadows the value in .env.averi, so unset it there, and retry',
    );

  const emptyCredential = (credential: string): SetupError => {
    const declaredUnder =
      environment !== undefined && overriddenNames.includes(credential) ?
        `environments.${environment}.credentials`
      : 'credentials:';
    return new SetupError(
      `Credential "$${credential}" is empty` +
        `${environment === undefined ? '' : ` in environment "${environment}"`} ` +
        `(declared as "" under ${declaredUnder}) — give it a value there ` +
        '(a ${VAR} set in .env.averi keeps the secret out of averi.yaml), and retry',
    );
  };

  /**
   * A `${` that opens no valid name is refused, not typed literally. An unclosed one is quoted only up to its name-like
   * characters, so the rest of a literal never reaches an error.
   */
  const expand = (template: string, credential?: string): string => {
    for (let at = template.indexOf('${'); at !== -1; at = template.indexOf('${', at + 2)) {
      if (VARIABLE.test(template.slice(at))) continue;
      const close = template.indexOf('}', at);
      const written =
        close === -1 ? `\${${NAME_LIKE.exec(template.slice(at + 2))?.[0] ?? ''}` : template.slice(at, close + 1);
      throw new SetupError(
        `"${written}" is not a variable reference${neededFor(credential)} — a \${VAR} name is letters, digits and _, ` +
          'not starting with a digit; correct it in averi.yaml, and retry',
      );
    }
    return template.replace(VARIABLES, (_, variable: string) => {
      const value = Object.hasOwn(env, variable) ? env[variable] : undefined;
      if (value === undefined || value === '') throw emptyVariable(variable, value === undefined, credential);
      return value;
    });
  };

  return Object.freeze({
    environment,
    overriddenNames,
    resolve(raw: string): ResolvedValue {
      if (raw.startsWith('$') && !raw.startsWith('${')) {
        const key = raw.slice(1);
        // Own names only: "$constructor" must not reach the object prototype.
        const template = Object.hasOwn(templates, key) ? templates[key] : undefined;
        if (template === undefined) {
          const where =
            environment === undefined ?
              'declare it under credentials:'
            : `declare it under credentials: or environments.${environment}.credentials`;
          throw new SetupError(`Unknown credential "$${key}" — ${where}`);
        }
        if (template === '') throw emptyCredential(key);
        const value = expand(template, key);
        if (value === '') throw new Error(`Credential "$${key}" expanded to an empty value — a bug in flow/credentials.ts`);
        return { value, secret: true };
      }
      if (raw.includes('${')) return { value: expand(raw), secret: true };
      return { value: raw, secret: false };
    },
  });
}

/** Formatting in the credential ("111-111-111") is display, not keystrokes. */
export const pinDigits = (value: string): string => value.replace(/\D/g, '');

const withNested = (step: Step): Step[] => [step, ...(childSteps(step) ?? []).flatMap(withNested)];

/**
 * Of every environment, since a device log does not say which one was typed, and line by line, as a log splits it. One
 * whose variable is unset has no value.
 */
export function configuredSecrets(cfg: AveriConfig, env: EnvValues): ReadonlySet<string> {
  const steps = Object.values(cfg.flows).flatMap((flow) => flow.steps).flatMap(withNested);
  const typed = steps.flatMap((s) => ('type' in s ? [s.type.value] : 'fill' in s ? [s.fill.value] : []));
  const pins = steps.flatMap((s) => ('type_pin' in s ? [s.type_pin.value] : []));
  const secrets = new Set<string>();
  const add = (secret: string): void => {
    for (const part of [secret, ...secret.split('\n').map((line) => line.trim())]) if (part.trim() !== '') secrets.add(part);
  };
  for (const environment of [undefined, ...Object.keys(cfg.environments ?? {})]) {
    const credentials = credentialsIn(cfg, env, environment);
    const secretIn = (raw: string): string[] => {
      try {
        const { value, secret } = credentials.resolve(raw);
        return secret ? [value] : [];
      } catch (e) {
        if (e instanceof SetupError) return [];
        throw e;
      }
    };
    const declared = Object.keys(templatesIn(cfg, environment)).map((name) => `$${name}`);
    for (const secret of [...declared, ...typed, ...pins].flatMap(secretIn)) add(secret);
    for (const pin of pins.flatMap(secretIn)) add(pinDigits(pin));
  }
  return secrets;
}

/** Averi quotes what a node holds with JSON.stringify, which escapes a quote, a backslash and a control character. */
const asJsonQuotes = (text: string): string => JSON.stringify(text).slice(1, -1);

/**
 * One pass over the union of all matches: replacing secret after secret breaks a later overlapping match and shows its
 * rest.
 */
export function redactSecrets(text: string, secrets: Iterable<string>): string {
  const spans: [number, number][] = [];
  for (const secret of new Set([...secrets].flatMap((s) => [s, asJsonQuotes(s)]))) {
    if (secret.length === 0) continue;
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) spans.push([at, at + secret.length]);
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let kept = 0;
  let [start, end] = spans[0];
  for (const [from, to] of spans.slice(1)) {
    if (from < end) end = Math.max(end, to);
    else {
      out += `${text.slice(kept, start)}***`;
      kept = end;
      [start, end] = [from, to];
    }
  }
  return `${out}${text.slice(kept, start)}***${text.slice(end)}`;
}
