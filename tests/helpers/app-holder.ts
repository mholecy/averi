import type { AppHolder } from '../../src/adapters/types.js';
import { appHolderText } from '../../src/interact/app-holder-text.js';

export const linkTextOf = (answer: AppHolder): string | undefined =>
  answer.holder === 'unknown' ? appHolderText({ link: 'unused: the words read the answer\'s app' }, answer) : undefined;

export const launchTextOf = (answer: AppHolder): string | undefined =>
  answer.holder === 'unknown' ? appHolderText({ app: answer.app }, answer) : undefined;

export const worded = (answer: AppHolder): { note?: string } => {
  const note = appHolderText({ app: 'dev.averi.lab' }, answer);
  return note === undefined ? {} : { note };
};
