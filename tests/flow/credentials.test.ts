import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { SetupError } from '../../src/flow/config.js';
import { resolveCredentials } from '../../src/flow/credentials.js';

/**
 * flow/credentials.ts: config + environment + requested name → frozen
 * credentials. The environment is a plain object here — the module reads no
 * `process.env`, so nothing is set up or scrubbed.
 */

const MULTI_ENV = `
app:
  ios: { bundleId: md.bank.app }
credentials:
  username: \${AVERI_BANK_USERNAME}
  pin: \${AVERI_BANK_PIN}
environments:
  alfons_dev:
    credentials:
      username: \${AVERI_ALFONS_USERNAME}
  starterkit:
    credentials:
      username: \${AVERI_STARTERKIT_USERNAME}
flows:
  login:
    steps:
      - type_pin: { value: $pin }
`;

describe('resolveCredentials', () => {
  const cfg = () => parseConfig(MULTI_ENV);
  const ENV = {
    AVERI_BANK_USERNAME: 'bank.user',
    AVERI_BANK_PIN: '1234',
    AVERI_ALFONS_USERNAME: 'martha.key',
    AVERI_STARTERKIT_USERNAME: 'starter.user',
  };

  it('returns base credentials when no environment is selected', () => {
    const r = resolveCredentials(cfg(), ENV);
    expect(r.environment).toBeUndefined();
    expect(r.resolve('$username')).toEqual({ value: 'bank.user', secret: true });
  });

  it('overlays only the keys the environment declares, inheriting the rest', () => {
    const r = resolveCredentials(cfg(), ENV, 'starterkit');
    expect(r.environment).toBe('starterkit');
    expect(r.resolve('$username').value).toBe('starter.user');
    // the shared secret is NOT repeated per environment and must still resolve
    expect(r.resolve('$pin').value).toBe('1234');
  });

  it('prefers the explicit request over AVERI_ENV', () => {
    expect(resolveCredentials(cfg(), { ...ENV, AVERI_ENV: 'alfons_dev' }, 'starterkit').environment).toBe('starterkit');
  });

  it('falls back to AVERI_ENV — read from the environment handed in, never from the process — then to defaultEnvironment', () => {
    expect(resolveCredentials(cfg(), { ...ENV, AVERI_ENV: 'starterkit' }).environment).toBe('starterkit');

    const withDefault = parseConfig(MULTI_ENV.replace('environments:', 'defaultEnvironment: alfons_dev\nenvironments:'));
    expect(resolveCredentials(withDefault, ENV).environment).toBe('alfons_dev');
  });

  it('names the source when the environment is unknown — the mix-up must not be silent', () => {
    expect(() => resolveCredentials(cfg(), ENV, 'nope')).toThrow(/Unknown environment "nope" \(from requested\)/);
    expect(() => resolveCredentials(cfg(), { ...ENV, AVERI_ENV: 'nope' })).toThrow(/from AVERI_ENV/);
  });

  it('rejects a defaultEnvironment that is not declared', () => {
    expect(() => parseConfig(MULTI_ENV.replace('environments:', 'defaultEnvironment: typo\nenvironments:'))).toThrow(
      /: Unknown environment "typo" \(from defaultEnvironment\) — known: \w/,
    );
    expect(() => parseConfig('app:\n  android: { package: a.b }\ndefaultEnvironment: typo\n')).toThrow(
      /: Unknown environment "typo" \(from defaultEnvironment\) — averi.yaml defines no environments$/,
    );
  });

  it('names exactly the credentials the environment overrides, in declaration order; none on base only', () => {
    expect(resolveCredentials(cfg(), ENV).overriddenNames).toEqual([]);
    expect(resolveCredentials(cfg(), ENV, 'starterkit').overriddenNames).toEqual(['username']);
    // frozen like the rest: the engine's trace line reads it, nothing may edit it
    expect(Object.isFrozen(resolveCredentials(cfg(), ENV, 'starterkit').overriddenNames)).toBe(true);
  });

  it('is frozen: a run cannot swap credentials under itself', () => {
    expect(Object.isFrozen(resolveCredentials(cfg(), ENV))).toBe(true);
  });
});

describe('Credentials.resolve — $name, ${VAR}, plain', () => {
  const cfg = parseConfig(MULTI_ENV);
  const ENV = { AVERI_BANK_USERNAME: 'bank.user', AVERI_BANK_PIN: '1234' };

  it('a plain string passes through and is not a secret', () => {
    expect(resolveCredentials(cfg, ENV).resolve('Continue')).toEqual({ value: 'Continue', secret: false });
  });

  it('a bare ${VAR} expands from the environment and is a secret', () => {
    expect(resolveCredentials(cfg, { ...ENV, TOKEN: 't0k' }).resolve('Bearer ${TOKEN}')).toEqual({
      value: 'Bearer t0k',
      secret: true,
    });
  });

  it('an undeclared credential names where to declare it — base only, or the environment too', () => {
    expect(() => resolveCredentials(cfg, ENV).resolve('$nonexistent')).toThrow(
      'Unknown credential "$nonexistent" — declare it under credentials:',
    );
    expect(() => resolveCredentials(cfg, ENV, 'starterkit').resolve('$nonexistent')).toThrow(
      'Unknown credential "$nonexistent" — declare it under credentials: or environments.starterkit.credentials',
    );
  });

  it('an unset variable names the variable, the credential and the environment, and says where to set it', () => {
    expect(() => resolveCredentials(cfg, ENV).resolve('${AVERI_TEST_MISSING}')).toThrow(
      'Environment variable AVERI_TEST_MISSING is not set — set it in .env.averi beside averi.yaml, or export it, and retry',
    );
    expect(() => resolveCredentials(cfg, ENV, 'starterkit').resolve('$username')).toThrow(
      'Environment variable AVERI_STARTERKIT_USERNAME is not set (needed for credential "username" in environment "starterkit") — set it in .env.averi beside averi.yaml, or export it, and retry',
    );
  });

  // `PASSWORD=` in .env.averi parses to "", and the adapters type "" as a
  // no-op (DeviceAdapter.typeText) — so an empty variable would have typed
  // nothing, passed, and been rejected by the bank one screen later, the
  // 2026-08-06 misdiagnosis shape. Refused like an unset one, saying which.
  it('an EMPTY variable is refused like an unset one, saying it is set but empty', () => {
    expect(() => resolveCredentials(cfg, { ...ENV, AVERI_TEST_EMPTY: '' }).resolve('${AVERI_TEST_EMPTY}')).toThrow(
      'Environment variable AVERI_TEST_EMPTY is set but empty — give it a value in .env.averi beside averi.yaml, or export it with one; an empty variable exported in the shell or CI shadows the value in .env.averi, so unset it there, and retry',
    );
    expect(() => resolveCredentials(cfg, { ...ENV, AVERI_STARTERKIT_USERNAME: '' }, 'starterkit').resolve('$username')).toThrow(
      'Environment variable AVERI_STARTERKIT_USERNAME is set but empty (needed for credential "username" in environment "starterkit") — give it a value in .env.averi beside averi.yaml, or export it with one; an empty variable exported in the shell or CI shadows the value in .env.averi, so unset it there, and retry',
    );
  });

  it('a LITERAL empty string is a plain value, not a credential: it passes through — "clear this field" stays writable', () => {
    expect(resolveCredentials(cfg, ENV).resolve('')).toEqual({ value: '', secret: false });
  });

  // With the empty check only in the `${VAR}` expansion, a credential declared
  // as "" — no variable in it — would resolve to "", be typed as nothing, and
  // the step would pass. A secret is never empty, whichever path produced it;
  // the remedy names the layer the "" was declared in.
  it('a credential declared as "" is refused like an empty variable, naming the layer it was declared in', () => {
    const literal = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
credentials:
  password: ""
  username: bank.user
environments:
  dev:
    credentials:
      username: ""
  prod:
    credentials:
      password: hunter2
`);
    expect(() => resolveCredentials(literal, {}).resolve('$password')).toThrow(
      'Credential "$password" is empty (declared as "" under credentials:) — give it a value there (a ${VAR} set in .env.averi keeps the secret out of averi.yaml), and retry',
    );
    // an environment that overrides a good base value with "" is named, not the base
    expect(() => resolveCredentials(literal, {}, 'dev').resolve('$username')).toThrow(
      'Credential "$username" is empty in environment "dev" (declared as "" under environments.dev.credentials) — give it a value there',
    );
    // inherited from the base inside an environment: the base is the layer to edit
    expect(() => resolveCredentials(literal, {}, 'dev').resolve('$password')).toThrow(
      'Credential "$password" is empty in environment "dev" (declared as "" under credentials:)',
    );
    // lazy: a base "" that the environment overrides is never refused
    expect(resolveCredentials(literal, {}, 'prod').resolve('$password')).toEqual({ value: 'hunter2', secret: true });
    // and an empty credential does not fail the resolution of another one
    expect(resolveCredentials(literal, {}).resolve('$username')).toEqual({ value: 'bank.user', secret: true });
  });

  // A name is looked up among what averi.yaml declares and what the environment holds, never through the object
  // prototype: "$constructor" reached Object's constructor and threw a TypeError (an escalating, not a setup, failure)
  // and `${toString}` typed the function's source as the secret.
  it('a name an object inherits is not declared: $constructor and ${toString} are refused as unknown and unset', () => {
    const creds = resolveCredentials(cfg, ENV);
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const unknown = (): unknown => creds.resolve(`$${name}`);
      expect(unknown).toThrow(SetupError);
      expect(unknown).toThrow(`Unknown credential "$${name}" — declare it under credentials:`);
    }
    for (const name of ['toString', 'constructor', 'valueOf']) {
      const unset = (): unknown => creds.resolve(`\${${name}}`);
      expect(unset).toThrow(SetupError);
      expect(unset).toThrow(`Environment variable ${name} is not set`);
    }
    // inside a credential's template too
    const inherited = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
credentials:
  password: \${toString}
`);
    expect(() => resolveCredentials(inherited, {}).resolve('$password')).toThrow(
      'Environment variable toString is not set (needed for credential "password")',
    );
    // a name the environment does hold as its own is read as any other
    expect(resolveCredentials(cfg, { constructor: 'c0n' }).resolve('${constructor}')).toEqual({ value: 'c0n', secret: true });
  });

  // The other side of the own-name rule: a name averi.yaml DOES declare is one, `__proto__` included. It vanished at
  // load, so `$__proto__` was refused as never declared.
  it('a credential declared as __proto__ resolves, and an environment overrides it like any other', () => {
    const declared = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
credentials:
  __proto__: \${AVERI_BASE_PASS}
environments:
  dev:
    credentials:
      __proto__: dev-pass
`);
    expect(resolveCredentials(declared, { AVERI_BASE_PASS: 'base-pass' }).resolve('$__proto__')).toEqual({
      value: 'base-pass',
      secret: true,
    });
    const dev = resolveCredentials(declared, {}, 'dev');
    expect(dev.resolve('$__proto__')).toEqual({ value: 'dev-pass', secret: true });
    expect(dev.overriddenNames).toEqual(['__proto__']);
  });

  // A `${` whose name the variable pattern does not match was typed literally (and logged `***`): the run handed the
  // field the text `${APP-PASS}`. It is refused at the step, naming what was written.
  it('a ${ the variable pattern does not match is refused, naming it — never typed literally', () => {
    const creds = resolveCredentials(cfg, { ...ENV, APP_PASS: 'pw' });
    for (const [raw, named] of [
      ['${APP-PASS}', '${APP-PASS}'],
      ['pre ${1ST} post', '${1ST}'],
      ['${OPEN', '${OPEN'],
      // unclosed: only `${` and the name-like characters after it, never the rest of a literal that holds it
      ['pa${ss!w0rd', '${ss'],
      ['${APP_PASS}-${}', '${}'],
    ] as const) {
      const refused = (): unknown => creds.resolve(raw);
      expect(refused, raw).toThrow(SetupError);
      expect(refused, raw).toThrow(`"${named}" is not a variable reference`);
    }
    const malformed = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
credentials:
  password: "\${APP-PASS}"
`);
    expect(() => resolveCredentials(malformed, {}).resolve('$password')).toThrow(
      '"${APP-PASS}" is not a variable reference (needed for credential "password")',
    );
    // a well-formed reference beside literal text still expands, and `$100` stays a credential name, refused loud
    expect(creds.resolve('x-${APP_PASS}-y')).toEqual({ value: 'x-pw-y', secret: true });
    expect(() => creds.resolve('$100')).toThrow('Unknown credential "$100"');
  });

  it('expansion is lazy: a declared credential whose variable is unset fails only the step that uses it', () => {
    const creds = resolveCredentials(cfg, { AVERI_BANK_USERNAME: 'bank.user' }); // no pin
    expect(creds.resolve('$username').value).toBe('bank.user');
    expect(() => creds.resolve('$pin')).toThrow(/AVERI_BANK_PIN is not set/);
  });
});
