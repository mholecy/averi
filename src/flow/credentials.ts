import { defines, namesOf, SetupError, unknownLine, type AveriConfig } from './config.js';

/**
 * Credentials: which values a flow's `$name` and `${VAR}` stand for, and what text shows of them
 * (`redactSecrets`).
 *
 * The environment is a VALUE. The loader (flow/load.ts) assembles it once —
 * the real process environment over the sibling `.env.averi` — and hands it
 * beside the config; this module turns config + environment + the requested
 * environment name into frozen `Credentials`, and `process.env` is read in
 * exactly one function under flow/ (the loader's) and written nowhere. With
 * the values in `process.env`, modules would share one hidden global and the
 * engine an ordering rule no type states (built before `loadProjectConfig`,
 * it would skip `.env.averi` and tell the user to create a file they already
 * have); as a parameter, an engine cannot be built without the environment
 * it resolves from.
 *
 * Expansion is LAZY, at the step that uses the value:
 * a declared credential whose `${VAR}` is unset fails the run that types it,
 * not every run — an `sms` credential only the OTP flow needs must not fail a
 * plain login. Eager resolution at construction was rejected for that reason.
 */

/**
 * The environment a run sees — the values `${VAR}` expands from. Assembled by
 * the loader, never `process.env` itself; `undefined` marks a name that is
 * not set, as in the real environment.
 */
export type EnvValues = Readonly<Record<string, string | undefined>>;

export interface ResolvedValue {
  value: string;
  /** True when the value came from a credential or a `${VAR}` — register it for redaction. */
  secret: boolean;
}

export interface Credentials {
  /** The environment actually applied, or undefined when running on base only. */
  readonly environment: string | undefined;
  /**
   * The credential NAMES the active environment overrides, in declaration
   * order; empty on base only. Computed where the layering is applied, so the
   * engine's first trace line reads it here instead of re-deriving it from
   * `cfg.environments`.
   */
  readonly overriddenNames: readonly string[];
  /**
   * `$name` → credentials[name] → `${VAR}` expansion from the env; a bare
   * `${VAR}` expands too; plain strings pass through. Throws SetupError —
   * which aborts the reach ladder rather than escalating it — for an
   * undeclared credential, an unset or EMPTY variable, a credential
   * declared as "" — a secret is never empty — or a `${` that is no
   * variable reference, naming what to declare, set or correct.
   */
  resolve(raw: string): ResolvedValue;
}

/** The characters a variable's name is made of: letters, digits and _. */
const NAME_CHARACTERS = 'A-Za-z0-9_';

/**
 * A variable's name, as a `${VAR}` and a `.env.averi` line write it: NAME_CHARACTERS, not starting with a digit. The
 * one pattern every variable regex is built from, flow/load.ts#parseEnvFile's included.
 */
export const VARIABLE_NAME = new RegExp(`[A-Za-z_][${NAME_CHARACTERS}]*`);

/** A `${VAR}` reference at the start of a text: a `${` that opens one is expanded, any other is refused (`expand`). */
const VARIABLE = new RegExp(`^\\$\\{${VARIABLE_NAME.source}\\}`);

/** Every `${VAR}` reference in a text, its name captured: what `expand` replaces. */
const VARIABLES = new RegExp(`\\$\\{(${VARIABLE_NAME.source})\\}`, 'g');

/** The name-like characters an unclosed `${` is followed by, a leading digit included: what its refusal quotes. */
const NAME_LIKE = new RegExp(`^[${NAME_CHARACTERS}]*`);

interface SelectedEnvironment {
  name: string;
  source: 'requested' | 'AVERI_ENV' | 'defaultEnvironment';
}

/**
 * The environment a run selects and where its name came from — THE precedence, most specific first: explicit
 * `requested` (tool argument) → `AVERI_ENV` (settable from `.env.averi`, so switching backend is one line in an
 * already-gitignored file) → `defaultEnvironment:`. Undefined when none is selected: base credentials only.
 */
export function selectedEnvironment(
  cfg: AveriConfig,
  env: EnvValues,
  requested?: string,
): SelectedEnvironment | undefined {
  if (requested !== undefined) return { name: requested, source: 'requested' };
  if (env.AVERI_ENV !== undefined) return { name: env.AVERI_ENV, source: 'AVERI_ENV' };
  if (cfg.defaultEnvironment !== undefined) return { name: cfg.defaultEnvironment, source: 'defaultEnvironment' };
  return undefined;
}

/** The line refusing a selected environment averi.yaml does not declare, naming where its name came from. */
const unknownSelected = (cfg: AveriConfig, selected: SelectedEnvironment): string =>
  unknownLine(
    `environment "${selected.name}" (from ${selected.source})`,
    'environment',
    Object.keys(namesOf('environment', cfg)),
  );

/**
 * The line refusing the environment a run would select (selectedEnvironment), or undefined when it is declared or
 * none is selected. Worded as flow/config.ts#unknownLine words every unknown name, so it can stand in one list with
 * unknown state and flow names; resolveCredentials throws the same line.
 */
export function unknownEnvironment(cfg: AveriConfig, env: EnvValues, requested?: string): string | undefined {
  const selected = selectedEnvironment(cfg, env, requested);
  if (selected === undefined || defines('environment', selected.name, cfg)) return undefined;
  return unknownSelected(cfg, selected);
}

/**
 * Pick the credential set for a run: base `credentials:` overlaid per-key with
 * `environments.<name>.credentials`, resolved ONCE so a run cannot type one
 * environment's username and another's password. An unknown name throws here,
 * in unknownEnvironment's words, before any STEP; unknownEnvironment asks the
 * same question without throwing, so the refusal can come before any device.
 *
 * Which environment, if any: selectedEnvironment's precedence; none selected
 * is base only.
 *
 * Why this exists: one username for two backends caused an hour's
 * misdiagnosis — the wrong login name is rejected by the bank one screen AFTER
 * it is typed, so an environment mix-up presents as a credentials problem.
 */
export function resolveCredentials(cfg: AveriConfig, env: EnvValues, requested?: string): Credentials {
  const selected = selectedEnvironment(cfg, env, requested);
  const name = selected?.name;
  const base = cfg.credentials ?? {};
  let templates: Readonly<Record<string, string>> = base;
  let overriddenNames: readonly string[] = [];
  if (selected !== undefined) {
    const environmentEntry = defines('environment', selected.name, cfg) ? cfg.environments?.[selected.name] : undefined;
    if (environmentEntry === undefined) throw new SetupError(unknownSelected(cfg, selected));
    templates = { ...base, ...environmentEntry.credentials };
    overriddenNames = Object.freeze(Object.keys(environmentEntry.credentials ?? {}));
  }
  const environment = name;

  // " (needed for credential "x" in environment "y")" — who the refused value
  // was for, empty for a bare `${VAR}` in a step.
  const neededFor = (credential?: string): string =>
    credential ?
      ` (needed for credential "${credential}"` +
      `${environment === undefined ? '' : ` in environment "${environment}"`})`
    : '';

  /**
   * THE rule, one owner: a secret is never empty. The adapters type "" as a
   * no-op on both platforms, so a step that typed an empty secret would pass
   * — `fill` as `***`, `type_pin` as "0 digits" — and the bank would reject
   * the login one screen later: the misdiagnosis shape this module exists to
   * prevent.
   *
   * An empty secret has exactly two origins, and each gets the remedy for
   * its origin — one builder each, the pair below and nothing else in averi
   * words this refusal:
   * - emptyVariable: a `${VAR}` that is unset or set but EMPTY (a `PASSWORD=` line in
   *   .env.averi parses to ""). Refused per VARIABLE, even when the text
   *   around it would leave the whole value non-empty (`Bearer ${TOKEN}`):
   *   an empty variable is the misconfiguration either way.
   * - emptyCredential: a credential whose template is itself empty (`credentials:
   *   { password: "" }`), the one way a `$name` can be empty once every
   *   variable in it is non-empty — a literal never meets the variable check.
   *
   * Lazy like every other refusal here: at the step that uses the value, not
   * at load — a base `password: ""` that every environment overrides is
   * never typed, and an unused credential must not fail a run that does not
   * need it. A PLAIN step value (`fill: { value: "" }`, `type_text ""`) is
   * not a secret and never comes through here: "clear this field" stays
   * writable.
   */
  const emptyVariable = (variable: string, unset: boolean, credential?: string): SetupError =>
    // An exported variable wins over .env.averi (flow/load.ts#envBeside), so
    // an empty one in the shell or CI shadows a real value in the file: "set
    // it in .env.averi" would then change nothing — say so.
    new SetupError(
      unset ?
        `Environment variable ${variable} is not set${neededFor(credential)} — set it in .env.averi beside averi.yaml, or export it, and retry`
      : `Environment variable ${variable} is set but empty${neededFor(credential)} — give it a value in .env.averi beside averi.yaml, or export it with one; ` +
          'an empty variable exported in the shell or CI shadows the value in .env.averi, so unset it there, and retry',
    );

  const emptyCredential = (credential: string): SetupError => {
    // Name the layer the empty template came from: the remedy is an edit
    // THERE, and an environment that overrides a good base value with ""
    // must not send the reader to the base.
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
   * Every `${VAR}` in `template` replaced by its value. A `${` the name pattern does not match (`${APP-PASS}`, `${1ST}`,
   * an unclosed `${OPEN`) is refused, naming what was written: left as it stands it would be typed literally, and
   * logged `***` as a secret. Named up to its `}`; an unclosed one only as `${` and the name-like characters after it,
   * so the rest of a literal that merely holds `${` never reaches an error. A name is read only as the environment's
   * OWN: `${toString}` must not reach the object prototype and type a function's source.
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
        // Only a name averi.yaml declares: "$constructor" must not reach the object prototype.
        const template = Object.hasOwn(templates, key) ? templates[key] : undefined;
        if (template === undefined) {
          const where =
            environment === undefined ?
              'declare it under credentials:'
            : `declare it under credentials: or environments.${environment}.credentials`;
          throw new SetupError(`Unknown credential "$${key}" — ${where}`);
        }
        // Two facts, two checks: a template that is "" is the author's
        // declaration (refused with the layer to edit); a non-empty template
        // whose expansion is "" cannot happen — expand refuses every empty
        // variable — so it is a plain Error, a bug here, not a config remedy.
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

/**
 * What a run's text shows of its secrets (the values `resolve` marked `secret`), for the engine's one seam,
 * flow/engine.ts#FlowEngine.redact, which every trace line and failure message passes through.
 *
 * `text` with every place any secret matches starred, in one pass over the text: each occurrence of each secret
 * (overlapping ones too) is an interval, and the union of the intervals is replaced, one `***` per run of
 * overlapping matches. Replacing secret after secret would not do: the first one's stars break a later one's match,
 * and the rest of it shows (`1234` then `123456` over "123456" left `***56`), whatever order they are taken in
 * (`abcd` and `cdef` over "abcdef"). Matches that only touch stay apart, `******`, as two secrets side by side.
 */
export function redactSecrets(text: string, secrets: Iterable<string>): string {
  const spans: [number, number][] = [];
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) spans.push([at, at + secret.length]);
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let kept = 0; // where the text not yet copied starts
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
