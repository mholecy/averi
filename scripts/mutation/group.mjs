// @ts-check
import { readFileSync } from 'node:fs';

/**
 * Plain JS: stryker.config.mjs is loaded by node, without tsx. The groups:
 * docs/adr/0038-a-mutation-run-guards-the-pure-leaves-tests.md.
 */

export const GROUPS = /** @type {const} */ (['core', 'draw-order', 'interact', 'adapters', 'ocr-fold', 'batch', 'android', 'wda', 'reading', 'scene', 'lab']);
export const GROUP_ENV = 'AVERI_MUTATE_GROUP';

const SCOPE = 'scripts/mutation/scope.json';
export const GROUP_WORDS = `${GROUPS.slice(0, -1).join(', ')} or ${GROUPS[GROUPS.length - 1]}`;

/**
 * @param {unknown} name
 * @returns {name is typeof GROUPS[number]}
 */
export const isGroup = (name) => /** @type {readonly unknown[]} */ (GROUPS).includes(name);

export const readScopeFile = () => JSON.parse(readFileSync(new URL('./scope.json', import.meta.url), 'utf8'));

/**
 * @param {Record<string, { group?: unknown }>} scope
 * @returns {string[]}
 */
export function scopeErrors(scope) {
  const errors = [];
  for (const [file, { group }] of Object.entries(scope)) {
    if (group === undefined) errors.push(`${file}: has no group in ${SCOPE} (${GROUP_WORDS})`);
    else if (!isGroup(group)) {
      errors.push(`${file}: group ${JSON.stringify(group)} in ${SCOPE} is not ${GROUP_WORDS}`);
    }
  }
  for (const group of GROUPS) {
    if (!Object.values(scope).some((m) => m.group === group)) errors.push(`group ${group}: no module in ${SCOPE}`);
  }
  return errors;
}

/**
 * @template {{ group?: unknown }} T
 * @param {Readonly<Record<string, T>>} scope
 * @param {string} group
 * @returns {Record<string, T>}
 */
export const groupScope = (scope, group) => Object.fromEntries(Object.entries(scope).filter(([, m]) => m.group === group));

/**
 * No group in `env` is Stryker started by hand: the whole scope.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {Record<string, { tests: readonly string[], group?: unknown }>} [scope]
 */
export function scopeOf(env, scope = readScopeFile()) {
  const errors = scopeErrors(scope);
  if (errors.length > 0) throw new Error(`${SCOPE}: ${errors.join('; ')}`);
  const group = env[GROUP_ENV];
  if (group !== undefined && !isGroup(group)) {
    throw new Error(`${GROUP_ENV}=${group}: not a mutation group (${GROUP_WORDS})`);
  }
  const own = group === undefined ? scope : groupScope(scope, group);
  return { group, scope: own, tests: [...new Set(Object.values(own).flatMap((m) => m.tests))], files: filesOf(group) };
}

/** @param {string | undefined} group */
export function filesOf(group) {
  const suffix = group === undefined ? '' : `-${group}`;
  return {
    incremental: `reports/mutation/stryker-incremental${suffix}.json`,
    json: `reports/mutation/mutation${suffix}.json`,
    html: `reports/mutation/mutation${suffix}.html`,
    tempDir: `reports/mutation/stryker-tmp${suffix}`,
  };
}
