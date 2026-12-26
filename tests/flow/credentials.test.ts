import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { SetupError } from '../../src/flow/config.js';
import { configuredSecrets, redactSecrets, resolveCredentials } from '../../src/flow/credentials.js';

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
    expect(() => resolveCredentials(literal, {}, 'dev').resolve('$username')).toThrow(
      'Credential "$username" is empty in environment "dev" (declared as "" under environments.dev.credentials) — give it a value there',
    );
    expect(() => resolveCredentials(literal, {}, 'dev').resolve('$password')).toThrow(
      'Credential "$password" is empty in environment "dev" (declared as "" under credentials:)',
    );
    expect(resolveCredentials(literal, {}, 'prod').resolve('$password')).toEqual({ value: 'hunter2', secret: true });
    expect(resolveCredentials(literal, {}).resolve('$username')).toEqual({ value: 'bank.user', secret: true });
  });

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
    const inherited = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
credentials:
  password: \${toString}
`);
    expect(() => resolveCredentials(inherited, {}).resolve('$password')).toThrow(
      'Environment variable toString is not set (needed for credential "password")',
    );
    expect(resolveCredentials(cfg, { constructor: 'c0n' }).resolve('${constructor}')).toEqual({ value: 'c0n', secret: true });
  });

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

  it('a ${ the variable pattern does not match is refused, naming it — never typed literally', () => {
    const creds = resolveCredentials(cfg, { ...ENV, APP_PASS: 'pw' });
    for (const [raw, named] of [
      ['${APP-PASS}', '${APP-PASS}'],
      ['pre ${1ST} post', '${1ST}'],
      ['${OPEN', '${OPEN'],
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
    expect(creds.resolve('x-${APP_PASS}-y')).toEqual({ value: 'x-pw-y', secret: true });
    expect(() => creds.resolve('$100')).toThrow('Unknown credential "$100"');
  });

  it('expansion is lazy: a declared credential whose variable is unset fails only the step that uses it', () => {
    const creds = resolveCredentials(cfg, { AVERI_BANK_USERNAME: 'bank.user' });
    expect(creds.resolve('$username').value).toBe('bank.user');
    expect(() => creds.resolve('$pin')).toThrow(/AVERI_BANK_PIN is not set/);
  });
});

describe('redactSecrets', () => {
  it.each(['CORP\\bob', 'pa"ss', 'tab\there', 'plain'])('masks %j as it is and as JSON quotes it', (secret) => {
    expect(redactSecrets(`typed ${secret}, the field holds ${JSON.stringify(secret)}`, [secret])).toBe('typed ***, the field holds "***"');
  });
});

describe('configuredSecrets', () => {
  const PROJECT = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
credentials:
  username: martha.key
  password: \${BASE_PASSWORD}
  pin: \${PIN}
  card: \${UNSET_CARD}
  coupon: ""
defaultEnvironment: dev
environments:
  dev:
    credentials: { password: "\${DEV_PASSWORD}" }
  staging:
    credentials: { password: "St4ging-Pw", token: "tok-\${PIN}" }
flows:
  login:
    steps:
      - fill: { id: search, value: Accounts }
      - branch:
          - when: { element: { id: otp } }
            do: [{ ios: { type: { value: "\${OTP}" } } }]
      - optional: [{ fill: { id: memo, value: "memo \${MEMO}" } }]
      - type_pin: { value: $pin }
`);
  const ENV = { AVERI_ENV: 'gone', BASE_PASSWORD: 'base-pw', DEV_PASSWORD: 'dev-pw', PIN: '111-222', OTP: '830517', MEMO: 'Zlatko', OTHER: 'unused' };

  it("is what a flow would redact in any environment: every credential, a step's ${VAR}, a PIN also as typed", () => {
    expect([...configuredSecrets(PROJECT, ENV)].sort()).toEqual(
      ['martha.key', 'base-pw', 'dev-pw', 'St4ging-Pw', 'tok-111-222', '111-222', '111222', '830517', 'memo Zlatko'].sort(),
    );
  });

  it('a credential with no value leaves the others', () => {
    expect([...configuredSecrets(PROJECT, {})].sort()).toEqual(['St4ging-Pw', 'martha.key']);
  });

  it("a PIN written as a step's own ${VAR} is hidden as written and as typed", () => {
    const project = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
flows:
  pin:
    steps: [{ type_pin: { value: "\${PIN}" } }]
`);
    expect([...configuredSecrets(project, { PIN: '111-222' })].sort()).toEqual(['111-222', '111222']);
  });

  it('a secret of several lines is hidden line by line, as a log splits it', () => {
    const project = parseConfig('app: {}\ncredentials:\n  password: |\n    hunter2\n  key: "first-half\\r\\n\\r\\n  \\n  second-half  \\nthird"\n');
    const secrets = configuredSecrets(project, {});
    expect(redactSecrets('password=hunter2 key=first-half', secrets)).toBe('password=*** key=***');
    expect(redactSecrets('trimmed by the logger: second-half', secrets)).toBe('trimmed by the logger: ***');
  });
});
