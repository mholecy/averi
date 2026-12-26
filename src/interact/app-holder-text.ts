import type { AppHolder, ChooserButton, ChooserSheet, LinkAlert, LinkChooser, Point } from '../adapters/types.js';

export type HeldSubject = { link: string } | { app: string };

const NAMES_A_HOLDER: Record<AppHolder['holder'], boolean> = { none: false, alert: true, chooser: true, unknown: false };
export const holdsTheApp = (answer: AppHolder): boolean => NAMES_A_HOLDER[answer.holder];

export const heldReadAdvice = (answer: AppHolder): string | undefined =>
  answer.holder === 'unknown' && answer.wait === 'unchecked' ? answer.readAdvice : undefined;

export function appHolderText(subject: HeldSubject, answer: AppHolder): string | undefined {
  switch (answer.holder) {
    case 'none':
      return undefined;
    case 'unknown':
      return unknownText(subject, answer);
    case 'alert':
      return alertText(subject, answer.alert);
    case 'chooser':
      return chooserText(subject, answer.chooser);
    default: {
      const unworded: never = answer;
      return unworded;
    }
  }
}

const ANSWER_IT = '— take a screenshot, and if it shows a system alert, answer it (every launch stays behind it until then). ';

/** Never "the alert is up": nothing here looked for it. */
const linkSaw = (app: string): string =>
  `averi did not see ${app} come forward after the link: iOS may be asking to confirm it ("Open in “…”?") or ` +
  `another app may be in front ${ANSWER_IT}`;

const linkUnchecked = (app: string): string =>
  `averi could not check that ${app} came forward after the link: if iOS asks to confirm it ("Open in “…”?"), the ` +
  `link waits behind the alert ${ANSWER_IT}`;

const linkNotAsked = (app: string): string =>
  `whether ${app} came forward after the link was not checked (WebDriverAgent is not running yet) — if iOS asks ` +
  '"Open in “…”?", answer it (a screenshot shows it)';

const SPRINGBOARD_TREE = '. A screenshot does tell one thing here: whether a system alert is in front (answer it) or the home screen still is';

/** A link is never said "Opened" here: it may wait behind iOS's "Open in …?". */
function unknownText(subject: HeldSubject, answer: Extract<AppHolder, { holder: 'unknown' }>): string | undefined {
  const forLink = 'link' in subject;
  switch (answer.wait) {
    case 'not-asked':
      return forLink ? linkNotAsked(answer.app) : undefined;
    case 'saw':
      return `${forLink ? linkSaw(answer.app) : ''}${answer.detail}${answer.springBoardTree === true ? SPRINGBOARD_TREE : ''}`;
    case 'unchecked':
      return `${forLink ? linkUnchecked(answer.app) : ''}${answer.detail}`;
    default: {
      const unworded: never = answer;
      return unworded;
    }
  }
}

/** `<label>` is literal: the button list before it quotes every label. */
const ALERT_ADVICE =
  'Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y (averi taps nothing itself); ' +
  'every launch stays behind the alert until it is answered';

const alertButtonsText = (alert: LinkAlert): string =>
  `${alert.buttons.length === 1 ? 'button' : 'buttons'} ${alert.buttons.map((b) => `"${b.label}" at ${bracketedPoint(b.centre)}`).join(', ')}`;

/** "it asks" only for a link whose alert names its app: any other alert may belong to something earlier. */
function alertText(subject: HeldSubject, alert: LinkAlert): string {
  const isUp = `a system alert is up, "${alert.title}"`;
  const says = (what: string) => `${what} — ${alertButtonsText(alert)}. ${ALERT_ADVICE}`;
  return 'link' in subject
    ? `iOS has not opened ${subject.link} yet: ${says(alert.asksForApp ? `it asks "${alert.title}"` : isUp)}`
    : `iOS has not brought ${subject.app} forward yet: ${says(isUp)} — then read again before trusting a read`;
}

function chooserText(subject: HeldSubject, chooser: LinkChooser): string {
  if ('link' in subject) {
    return (
      `Android has not opened ${subject.link} yet: its chooser (${chooser.component}) is in front, asking which app ` +
      `opens it. ${chooserAdvice(chooser, 'such links', 'the link')}`
    );
  }
  return (
    `Android has not brought ${subject.app} forward yet: its chooser (${chooser.component}) is in front, and ` +
    `${subject.app} is not. ${chooserAdvice(chooser, 'the intent it answers', 'the chooser')} Naming the activity ` +
    '(`activity:` on the launch step / launch_app) starts it without the chooser.'
  );
}

/**
 * Never "Always": it writes a preferred activity, a device change every later run inherits. "if it shows one": a share
 * sheet's chooser opens the tapped app and has no such button.
 */
function chooserAdvice({ sheet }: LinkChooser, defaultFor: string, drops: string): string {
  return sheet === undefined
    ? `Take a ui_snapshot, tap the app you mean, then its "Just once" button if it shows one ${adviceEnd('"Always"', defaultFor, drops)}`
    : `${sheetSays(sheet)}. ${sheetAdvice(sheet, defaultFor, drops)}`;
}

/** By coordinates, as two rows may share a label; the buttons by id, which no language changes. */
function sheetAdvice(sheet: ChooserSheet, defaultFor: string, drops: string): string {
  const enables = sheet.once.disabled || sheet.always.disabled ? ' and enables the buttons' : '';
  return (
    `Tap the app's row at its x and y (one tap only selects it${enables}), then tap id:button_once ` +
    adviceEnd('id:button_always', defaultFor, drops)
  );
}

const adviceEnd = (never: string, defaultFor: string, drops: string): string =>
  `(never ${never}: it changes the device's default for ${defaultFor}); press_key back drops ${drops}. averi taps nothing itself.`;

function sheetSays(sheet: ChooserSheet): string {
  const title = sheet.title === undefined ? '' : ` "${sheet.title}"`;
  const apps = sheet.apps.map((a) => `"${a.label}"${a.detail === undefined ? '' : ` ("${a.detail}")`} at ${bracketedPoint(a.centre)}`);
  const button = (b: ChooserButton) => `"${b.label}" at ${bracketedPoint(b.centre)}${b.disabled ? ' (disabled)' : ''}`;
  return (
    `Its sheet${title} lists the ${apps.length === 1 ? 'app' : 'apps'} ${apps.join(', ')} and the buttons ` +
    `${button(sheet.once)}, ${button(sheet.always)}`
  );
}

const bracketedPoint = (p: Point): string => `(${p.x}, ${p.y})`;
