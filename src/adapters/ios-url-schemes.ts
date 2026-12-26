/** Lower-cased: iOS matches a scheme regardless of case. */
export function linkScheme(url: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();
}

export const isWebScheme = (scheme: string): boolean => scheme === 'http' || scheme === 'https';

/** A scheme missing here only costs one cached lookup per bundle. */
const SYSTEM_SCHEMES: ReadonlySet<string> = new Set([
  'tel',
  'telprompt',
  'mailto',
  'sms',
  'facetime',
  'facetime-audio',
  'maps',
  'itms-apps',
  'itms-services',
  'app-settings',
  'shortcuts',
]);

export const isSystemScheme = (scheme: string): boolean => SYSTEM_SCHEMES.has(scheme) || scheme.startsWith('x-apple-');

/** What plutil says for an absent key: the app declares no schemes, which is no read failure. */
export const PLUTIL_NO_SUCH_KEY = /No value at that key path/;

/** Throws on any other shape: the caller must say it could not read, not take it for "declares none". */
export function urlSchemes(json: string): string[] {
  const types: unknown = JSON.parse(json);
  if (!Array.isArray(types)) throw new Error('CFBundleURLTypes is not an array');
  const schemes: string[] = [];
  for (const type of types) {
    if (typeof type !== 'object' || type === null || Array.isArray(type)) throw new Error('a CFBundleURLTypes entry is not a dictionary');
    const listed: unknown = (type as Record<string, unknown>).CFBundleURLSchemes;
    if (listed === undefined) continue;
    if (!Array.isArray(listed) || !listed.every((s) => typeof s === 'string')) {
      throw new Error('CFBundleURLSchemes is not an array of strings');
    }
    for (const s of listed) schemes.push(s.toLowerCase());
  }
  return schemes;
}

/**
 * Where iOS keeps the answer to "Open in “App”?": the key is `<opener>--><scheme>`, the value the bundle id. A key
 * written before the link stops the alert.
 * docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md, amendment D58
 */
export const SCHEME_APPROVAL_DOMAIN = 'com.apple.launchservices.schemeapproval';
export const SIMCTL_OPENER = 'com.apple.CoreSimulator.CoreSimulatorBridge';

export const schemeApprovalKey = (scheme: string): string => `${SIMCTL_OPENER}-->${scheme.toLowerCase()}`;

export function schemeApprovalWrite(scheme: string, bundleId: string): string[] {
  return ['defaults', 'write', SCHEME_APPROVAL_DOMAIN, schemeApprovalKey(scheme), '-string', bundleId];
}
