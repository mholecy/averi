import { ExecError } from './exec.js';
import { linkScheme } from './ios-url-schemes.js';

/** What `simctl openurl` prints when no app takes the link's scheme (exit 115). */
const NO_HANDLER = /\(domain=LSApplicationWorkspaceErrorDomain, code=115\)/;

/** Thrown, not an AppHolder answer: every AppHolder answer is a link that went out (ADR 0043). */
export class NoLinkHandlerError extends Error {
  constructor(
    readonly scheme: string,
    cause: ExecError,
  ) {
    super(
      `No app on this simulator handles ${scheme}: links, so nothing opened (simctl openurl: LSApplicationWorkspaceErrorDomain, code 115). ` +
        "A link to an app's own scheme needs that app installed.",
      { cause },
    );
    this.name = 'NoLinkHandlerError';
  }
}

export function noLinkHandler(thrown: unknown, url: string): NoLinkHandlerError | undefined {
  if (!(thrown instanceof ExecError) || !NO_HANDLER.test(thrown.stderr)) return undefined;
  const scheme = linkScheme(url);
  return scheme === undefined ? undefined : new NoLinkHandlerError(scheme, thrown);
}
