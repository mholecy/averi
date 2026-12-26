import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TIMED_OUT, type CallResult } from '../../../scripts/truth/batch/bounded.js';
import {
  acceptedOf,
  CHECK_EXIT,
  checkExit,
  cellsHand,
  CHECK_OUTCOME,
  checkLine,
  checkWhy,
  chooserOf,
  focusOf,
  handlersOf,
  installedOf,
  missingHand,
  preferredOf,
  stateFileHand,
  stateHand,
  unknownInstallHand,
  unreachableOf,
  type AcceptedEntry,
  type FocusRead,
} from '../../../scripts/truth/batch/lab-chooser.js';
import {
  checkHand,
  CHOOSER_PACKAGES,
  defaultHand,
  focusedAppOf,
  focusedChooserOf,
  isChooser,
  lastChosenOf,
  leaksOf,
  unflaggedOf,
  type HandBase,
  type PreferredRead,
} from '../../../scripts/truth/chooser-readers.js';

const BATCH = join(import.meta.dirname, '..', '..', 'fixtures', 'batch');
const T4 = join(import.meta.dirname, '..', '..', 'fixtures');
const fixture = (name: string): string => readFileSync(join(BATCH, name), 'utf8');
const resolverXml = (selected = false): string => readFileSync(join(T4, `uiautomator-lab-resolver${selected ? '-selected' : ''}.xml`), 'utf8');
const withDefaultXml = (link: 'shared' | 'pair'): string => readFileSync(join(T4, `uiautomator-lab-resolver-with-default-${link}.xml`), 'utf8');

const ok = (out = '', err = ''): CallResult => ({ code: 0, timedOut: false, signal: null, out, err });
const exit = (code: number, out = '', err = ''): CallResult => ({ code, timedOut: false, signal: null, out, err });
const timedOut: CallResult = { code: TIMED_OUT, timedOut: true, signal: 'SIGKILL', out: '', err: '' };

const WHOLE = fixture('dumpsys-package-api33-b9-whole-trimmed.txt');
const BLOCK = fixture('dumpsys-package-preferred-api33-b10.txt');

/** Laid out by hand in the dump's shape: no captured dump holds a lab entry. */
const labEntry = (flag: 'true' | 'false' | 'none', component = 'dev.averi.lab/.Twin', authority = 'shared', scheme = 'averilab'): string =>
  [
    `      ${scheme}:`,
    `        9d3a2b9 ${component}`,
    `         mMatch=0x300000${flag === 'none' ? '' : ` mAlways=${flag}`}`,
    '          Selected from:',
    '            dev.averi.lab/.MainActivity',
    '            dev.averi.lab/.Twin',
    '          Action: "android.intent.action.VIEW"',
    '          Category: "android.intent.category.BROWSABLE"',
    '          Category: "android.intent.category.DEFAULT"',
    `          Scheme: "${scheme}"`,
    `          Authority: "${authority}": -1`,
  ].join('\n');
const withEntries = (...entries: string[]): string => BLOCK.replace('  Schemes:\n', `  Schemes:\n${entries.join('\n')}\n`);
const readOf = (dump: string): PreferredRead => preferredOf(ok(dump));

const launcher: FocusRead = focusOf(ok(fixture('dumpsys-window-focus-api33-b10-launcher-no-header.txt')));
const chooserUp: FocusRead = focusOf(ok(readFileSync(join(T4, 'dumpsys-window-focus-api33-b10-chooser.txt'), 'utf8')));
const SHARED_TWIN: AcceptedEntry = { authority: 'shared', component: /^dev\.averi\.lab\/\.Twin$/, why: "batch-11 E2's \"Just once\"" };

describe("preferredOf — only the `Preferred Activities User N:` block", () => {
  it("API 33's whole dump: the block read, the Activity Resolver Table's averilab handlers never a lab entry (batch-9's INCONCLUSIVE and cleanup ERROR)", () => {
    expect(WHOLE).toContain('Database versions:');
    expect(WHOLE).toContain('9d3a2b9 dev.averi.lab/.Twin');
    expect(readOf(WHOLE)).toEqual({ state: 'read', users: 1, lab: [] });
  });

  it("a dump with no such block is unread, never \"no lab entry\" (batch-9's harness artefact)", () => {
    const head = WHOLE.slice(0, WHOLE.indexOf('Preferred Activities User 0:'));
    expect(readOf(head)).toEqual({ state: 'unread', why: 'no `Preferred Activities User N:` block in the dump' });
    expect(readOf('')).toEqual({ state: 'unread', why: 'no `Preferred Activities User N:` block in the dump' });
    expect(readOf(BLOCK.replace('Preferred Activities User 0:', ' Preferred Activities User 0:')).state).toBe('unread');
    expect(readOf(BLOCK.replace('Preferred Activities User 0:', 'Preferred Activities User 0: x')).state).toBe('unread');
  });

  it('a read that failed or passed its bound is unread, with its exit', () => {
    expect(preferredOf(exit(1, '', 'error: device offline'))).toEqual({ state: 'unread', why: 'dumpsys package preferred: exit 1 error: device offline' });
    expect(preferredOf({ ...timedOut, out: BLOCK })).toEqual({ state: 'unread', why: `dumpsys package preferred: past its bound (exit ${TIMED_OUT}) Preferred Activities User 0:` });
  });

  it("batch-10's block: Gmail's mailto default (mAlways=true) is no lab leak; CRLF line ends read the same", () => {
    expect(BLOCK).toContain('com.google.android.gm/.ComposeActivityGmailExternal');
    expect(readOf(BLOCK)).toEqual({ state: 'read', users: 1, lab: [] });
    expect(readOf(BLOCK.replace(/\n/g, '\r\n'))).toEqual({ state: 'read', users: 1, lab: [] });
  });

  it('a lab entry: its text, component, mAlways and Authority; true a default, false the last-chosen entry "Just once" writes', () => {
    const p = readOf(withEntries(labEntry('false'), labEntry('true', 'dev.averi.lab/.MainActivity', 'pair')));
    expect(p).toEqual({
      state: 'read',
      users: 1,
      lab: [
        {
          text: '9d3a2b9 dev.averi.lab/.Twin | mMatch=0x300000 mAlways=false | Selected from: | dev.averi.lab/.MainActivity | dev.averi.lab/.Twin | Action: "android.intent.action.VIEW" | Category: "android.intent.category.BROWSABLE" | Category: "android.intent.category.DEFAULT" | Scheme: "averilab" | Authority: "shared": -1',
          component: 'dev.averi.lab/.Twin',
          always: false,
          authority: 'shared',
        },
        expect.objectContaining({ component: 'dev.averi.lab/.MainActivity', always: true, authority: 'pair' }),
      ],
    });
    if (p.state !== 'read') throw new Error('unread');
    expect(leaksOf(p).map((e) => e.component)).toEqual(['dev.averi.lab/.MainActivity']);
    expect(lastChosenOf(p).map((e) => e.component)).toEqual(['dev.averi.lab/.Twin']);
  });

  it('an entry with no mAlways line is neither a default nor last-chosen: it cannot be compared, so --check says unproven; one with no Authority has no authority key', () => {
    const p = readOf(withEntries(labEntry('none').replace('          Authority: "shared": -1', '')));
    if (p.state !== 'read') throw new Error('unread');
    expect(p.lab).toEqual([expect.objectContaining({ always: undefined })]);
    expect(Object.keys(p.lab[0])).toEqual(['text', 'component', 'always']);
    expect(leaksOf(p)).toEqual([]);
    expect(lastChosenOf(p)).toEqual([]);
    expect(unflaggedOf(p)).toHaveLength(1);
    expect(checkExit(launcher, p, [])).toBe(3);
    expect(checkLine(launcher, p, [])).toMatch(/^D55 check: ERROR — chooser no; preferred read \(1 user\); lab entries 1 \(defaults 0, last-chosen 0, no mAlways 1\); first: /);
    expect(checkExit(launcher, readOf(withEntries(labEntry('none'), labEntry('true'))), [])).toBe(1);
  });

  it("a lab entry by its component (another scheme) or by its scheme (another app's activity); mAlways read from the entry's first line after it only", () => {
    const https = labEntry('true', 'dev.averi.lab/.MainActivity', 'example.com', 'https');
    const other = labEntry('false', 'com.other.app/.Open');
    const late = labEntry('none').replace('            dev.averi.lab/.Twin', '            mAlways=false');
    const p = readOf(withEntries(https, other, late));
    if (p.state !== 'read') throw new Error('unread');
    expect(p.lab.map((e) => [e.component, e.always])).toEqual([
      ['dev.averi.lab/.MainActivity', true],
      ['com.other.app/.Open', false],
      ['dev.averi.lab/.Twin', undefined],
    ]);
  });

  it("a package only named like the lab's is no lab entry: dev.averi.lab.rn's handler is the RN app's", () => {
    const p = readOf(withEntries(labEntry('true', 'dev.averi.lab.rn/.MainActivity', 'shared', 'averilabrn')));
    expect(p).toEqual({ state: 'read', users: 1, lab: [] });
  });

  it("two users' blocks are both read; the block ends at the next top-level header", () => {
    const two = `${withEntries(labEntry('false'))}\nPreferred Activities User 10:\n  Schemes:\n${labEntry('true')}\n\nDomain verification status:\n${labEntry('true')}\n`;
    const p = readOf(two);
    if (p.state !== 'read') throw new Error('unread');
    expect(p.users).toBe(2);
    expect(p.lab.map((e) => e.always)).toEqual([false, true]);
  });
});

describe('acceptedOf — the last-chosen entries a batch accepts as the lab\'s known state', () => {
  it('by Authority and component, both; none without an Authority', () => {
    const p = readOf(withEntries(labEntry('false'), labEntry('false', 'dev.averi.lab/.Twin', 'pair'), labEntry('false').replace('          Authority: "shared": -1', '')));
    if (p.state !== 'read') throw new Error('unread');
    expect(p.lab.map((e) => acceptedOf(e, [SHARED_TWIN])?.why)).toEqual([SHARED_TWIN.why, undefined, undefined]);
    expect(acceptedOf(p.lab[0], [{ ...SHARED_TWIN, component: /^dev\.averi\.lab\/\.MainActivity$/ }])).toBeUndefined();
  });
});

describe('focusOf — the chooser in front by the harness\'s own reader of the focused activity over CHOOSER_FOCUS_COMMAND\'s read', () => {
  it("batch-10's chooser read names it; its launcher read none", () => {
    expect(chooserUp).toEqual({ state: 'read', chooser: 'android/com.android.internal.app.ResolverActivity' });
    expect(launcher).toEqual({ state: 'read', chooser: undefined });
  });

  it('a read that failed (grep found nothing: exit 1), passed its bound, or holds no focus line is unread', () => {
    expect(focusOf(exit(1))).toEqual({ state: 'unread', why: 'the focus read: exit 1' });
    expect(focusOf(timedOut).state).toBe('unread');
    expect(focusOf(ok('  Display: mDisplayId=0 (organized)\n'))).toEqual({ state: 'unread', why: 'the focus read holds no mFocusedApp= line' });
    expect(focusOf(ok('  mFocusedApp=null\n'))).toEqual({ state: 'read', chooser: undefined });
  });

  it('TL5: the focused activity decides, by itself — the focused window alone is unread, never "no chooser" and never a chooser', () => {
    const resolverWindow = '  mCurrentFocus=Window{db0395f u0 android/com.android.internal.app.ResolverActivity}\n';
    expect(focusOf(ok(resolverWindow))).toEqual({ state: 'unread', why: 'the focus read holds no mFocusedApp= line' });
    expect(focusOf(ok('  mCurrentFocus=null\n')).state).toBe('unread');
    const garbled = { state: 'unread', why: 'the focus read\'s mFocusedApp= line names no activity the reader can parse' };
    expect(focusOf(ok('  mFocusedApp=ActivityRecord{zz u0 NotAComponent}\n'))).toEqual(garbled);
    expect(focusOf(ok('  mFocusedApp=Token{1 something new}\n'))).toEqual(garbled);
    expect(focusOf(ok('  mFocusedApp=nullish\n'))).toEqual(garbled);
    expect(focusOf(ok('  mFocusedApp=null\r\n'))).toEqual({ state: 'read', chooser: undefined });
    expect(checkExit(focusOf(ok('  mFocusedApp=Token{1 something new}\n')), readOf(BLOCK), [])).toBe(CHECK_EXIT.unproven);
    const twoDisplays = '  mFocusedApp=ActivityRecord{1 u0 dev.averi.lab/.MainActivity} t1}\n  mFocusedApp=ActivityRecord{2 u0 android/com.android.internal.app.ResolverActivity} t2}\n';
    expect(focusOf(ok(twoDisplays)).state).toBe('unread');
    expect(checkExit(focusOf(ok(twoDisplays)), readOf(BLOCK), [])).toBe(CHECK_EXIT.unproven);
    expect(focusOf(ok(fixture('../dumpsys-window-focus-api33-b10-chooser-window-null.txt')))).toEqual({ state: 'read', chooser: 'android/com.android.internal.app.ResolverActivity' });
    const outgoing = '  mCurrentFocus=Window{db0395f u0 android/com.android.internal.app.ResolverActivity}\n  mFocusedApp=ActivityRecord{c72a554 u0 dev.averi.lab/.MainActivity} t1620}\n';
    expect(focusOf(ok(outgoing))).toEqual({ state: 'read', chooser: undefined });
    const api36 = (c: string) => ok(`  mFocusedApp=ActivityRecord{1a2b u0 ${c} t7}\n`);
    expect(focusOf(api36('com.android.intentresolver/.ChooserActivity'))).toEqual({ state: 'read', chooser: 'com.android.intentresolver/.ChooserActivity' });
    expect(focusOf(api36('com.example/.ResolverActivity'))).toEqual({ state: 'read', chooser: undefined });
    expect(focusOf(api36('android/com.android.internal.app.ResolverActivityX'))).toEqual({ state: 'read', chooser: undefined });
  });
});

describe('the harness\'s focus reader (chooser-readers.ts: live-chooser.ts\'s and --check\'s)', () => {
  it('focusedAppOf: the first mFocusedApp line\'s record, ended by `}` (API 33) or a space (API 36); none without one naming a component', () => {
    expect(focusedAppOf('  mFocusedApp=ActivityRecord{5846a8b u0 android/com.android.internal.app.ResolverActivity} t2642}\n')).toBe('android/com.android.internal.app.ResolverActivity');
    expect(focusedAppOf('  mFocusedApp=ActivityRecord{c u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity t2}\n')).toBe('com.google.android.apps.nexuslauncher/.NexusLauncherActivity');
    expect(focusedAppOf('  mFocusedApp=ActivityRecord{c u0 NotAComponent}\n')).toBeUndefined();
    expect(focusedAppOf('  mFocusedApp=null\n  mCurrentFocus=Window{d u0 a/.B}\n')).toBeUndefined();
    expect(focusedAppOf('  mFocusedApp=ActivityRecord{1 u0 a/.First}\n  mFocusedApp=ActivityRecord{2 u0 b/.Second}\n')).toBe('a/.First');
  });

  it('focusedChooserOf: exactly one mFocusedApp= line, read fail closed — `null` is no chooser, anything else unparsable unread', () => {
    const resolver = '  mFocusedApp=ActivityRecord{5846a8b u0 android/com.android.internal.app.ResolverActivity} t2642}';
    const launcher = '  mFocusedApp=ActivityRecord{c72a554 u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity} t1620}';
    expect(focusedChooserOf(`${resolver}\n`)).toEqual({ state: 'read', chooser: 'android/com.android.internal.app.ResolverActivity' });
    expect(focusedChooserOf(`  Display: mDisplayId=0 (organized)\n  mCurrentFocus=null\n${launcher}\n`)).toEqual({ state: 'read', chooser: undefined });
    expect(focusedChooserOf('  mFocusedApp=null\n')).toEqual({ state: 'read', chooser: undefined });
    expect(focusedChooserOf('  mFocusedApp=null \r\n')).toEqual({ state: 'read', chooser: undefined });
    expect(focusedChooserOf('  mCurrentFocus=null\n')).toEqual({ state: 'unread', why: 'the focus read holds no mFocusedApp= line' });
    const two = { state: 'unread', why: 'the focus read holds 2 mFocusedApp= lines, not one (one display\'s expected)' };
    expect(focusedChooserOf(`  Display: mDisplayId=0\n${launcher}\n  Display: mDisplayId=2\n${resolver}\n`)).toEqual(two);
    expect(focusedChooserOf(`${resolver}\n${resolver}\n`)).toEqual(two);
    expect(focusedChooserOf('  mFocusedApp=Token{1 something new}\n  mFocusedApp=null\n')).toEqual(two);
    const garbled = { state: 'unread', why: "the focus read's mFocusedApp= line names no activity the reader can parse" };
    expect(focusedChooserOf('  mFocusedApp=Token{1 something new}\n')).toEqual(garbled);
    expect(focusedChooserOf('  mFocusedApp=nullish\n')).toEqual(garbled);
  });

  it('isChooser: the platform\'s package and a Resolver or Chooser activity class; nothing else, nothing at all none', () => {
    expect([...CHOOSER_PACKAGES]).toEqual(['android', 'com.android.intentresolver']);
    expect(isChooser('android/com.android.internal.app.ResolverActivity')).toBe(true);
    expect(isChooser('com.android.intentresolver/.ChooserActivity')).toBe(true);
    expect(isChooser('android/com.android.internal.app.ResolverActivityX')).toBe(false);
    expect(isChooser('android/ResolverActivity')).toBe(false);
    expect(isChooser('dev.averi.lab/.ResolverActivity')).toBe(false);
    expect(isChooser('android/com.android.internal.app.ChooserActivity')).toBe(true);
    expect(isChooser('android/.ResolverActivity')).toBe(true);
    expect(isChooser('android/com.android.internal.app.NotResolverActivity')).toBe(false);
    expect(isChooser('dev.averi.lab/.MainActivity')).toBe(false);
    expect(isChooser(undefined)).toBe(false);
  });
});

describe('checkExit — --check\'s exits', () => {
  const clean = readOf(BLOCK);
  const lastChosen = readOf(withEntries(labEntry('false')));
  const aDefault = readOf(withEntries(labEntry('true')));
  const unread = preferredOf(exit(1));
  const focusUnread = focusOf(exit(1));

  it('0 clean, 1 a lab default, 3 unproven, 4 a chooser up, 5 accepted last-chosen only, 6 another last-chosen entry', () => {
    expect(CHECK_EXIT).toEqual({ clean: 0, leak: 1, unproven: 3, chooser: 4, accepted: 5, lastChosen: 6 });
    expect(checkExit(launcher, clean, [])).toBe(0);
    expect(checkExit(launcher, aDefault, [])).toBe(1);
    expect(checkExit(launcher, unread, [])).toBe(3);
    expect(checkExit(focusUnread, clean, [])).toBe(3);
    expect(checkExit(chooserUp, clean, [])).toBe(4);
    expect(checkExit(launcher, lastChosen, [SHARED_TWIN])).toBe(5);
    expect(checkExit(launcher, lastChosen, [])).toBe(6);
  });

  it("a default outranks everything, the chooser outranks unproven and last-chosen", () => {
    expect(checkExit(chooserUp, aDefault, [])).toBe(1);
    expect(checkExit(focusUnread, aDefault, [])).toBe(1);
    expect(checkExit(chooserUp, unread, [])).toBe(4);
    expect(checkExit(chooserUp, lastChosen, [SHARED_TWIN])).toBe(4);
    expect(checkExit(focusUnread, lastChosen, [SHARED_TWIN])).toBe(3);
  });

  it('5 needs every last-chosen entry accepted: one not on the list makes it 6', () => {
    const two = readOf(withEntries(labEntry('false'), labEntry('false', 'dev.averi.lab/.MainActivity', 'pair')));
    expect(checkExit(launcher, two, [SHARED_TWIN])).toBe(6);
  });

  it("checkLine: OK for 0 and 5, WARN for 6, FAIL for a default, ERROR for 3 and 4; the reads and the first lab entry said", () => {
    expect(checkLine(launcher, clean, [])).toBe('D55 check: OK — chooser no; preferred read (1 user); lab entries 0 (defaults 0, last-chosen 0)');
    const text = lastChosen.state === 'read' ? lastChosen.lab[0].text : '';
    expect(text.length).toBeGreaterThan(200);
    expect(checkLine(launcher, lastChosen, [SHARED_TWIN])).toBe(
      `D55 check: OK — chooser no; preferred read (1 user); lab entries 1 (defaults 0, last-chosen 1, accepted 1); first: ${text.slice(0, 200)}…`,
    );
    const short = readOf(withEntries('      averilab:\n        9d3a2b9 dev.averi.lab/.Twin\n         mMatch=0x300000 mAlways=false'));
    expect(checkLine(launcher, short, [SHARED_TWIN])).toBe('D55 check: WARN — chooser no; preferred read (1 user); lab entries 1 (defaults 0, last-chosen 1, accepted 0); first: 9d3a2b9 dev.averi.lab/.Twin | mMatch=0x300000 mAlways=false');
    expect(checkLine(launcher, lastChosen, [])).toMatch(/^D55 check: WARN — chooser no; preferred read \(1 user\); lab entries 1 \(defaults 0, last-chosen 1, accepted 0\); first: /);
    expect(checkLine(chooserUp, aDefault, [])).toMatch(/^D55 check: FAIL — chooser yes \(android\/com\.android\.internal\.app\.ResolverActivity\); preferred read \(1 user\); lab entries 1 \(defaults 1, last-chosen 0\); first: /);
    expect(checkLine(focusUnread, unread, [])).toBe('D55 check: ERROR — chooser unread (the focus read: exit 1); preferred unread (dumpsys package preferred: exit 1)');
    expect(checkLine(chooserUp, clean, [])).toBe('D55 check: ERROR — chooser yes (android/com.android.internal.app.ResolverActivity); preferred read (1 user); lab entries 0 (defaults 0, last-chosen 0)');
    expect(checkLine(launcher, readOf(`${BLOCK}\nPreferred Activities User 10:\n`), [])).toContain('preferred read (2 users)');
  });
});

describe('handlersOf — `cmd package query-activities --brief` counted', () => {
  it("batch-10's reads: averilab://shared/open 2 (MainActivity and Twin), averilab://cell/open 1", () => {
    expect(handlersOf(ok(fixture('query-activities-api33-b10-shared.txt')))).toBe(2);
    expect(handlersOf(ok(fixture('query-activities-api33-b10-cell.txt')))).toBe(1);
  });

  it("none: `No activities found` is 0; a header whose count is not the lines', a failed read, or no header, is why not", () => {
    expect(handlersOf(ok('No activities found\n'))).toBe(0);
    expect(handlersOf(ok(fixture('query-activities-api33-b10-shared.txt').replace('2 activities found:', '3 activities found:')))).toEqual({ why: 'query-activities said 3 activities but listed 2' });
    expect(handlersOf(exit(255, '', 'Unknown command'))).toEqual({ why: 'query-activities: exit 255 Unknown command' });
    expect(handlersOf(ok('dev.averi.lab/.MainActivity\n'))).toEqual({ why: 'query-activities printed no `N activities found:` line: dev.averi.lab/.MainActivity' });
    expect(handlersOf(ok('1 activity found:\n  Activity #0:\n    dev.averi.lab/.MainActivity\n'))).toBe(1);
  });
});

describe('unreachableOf and installedOf — `adb get-state` first, then `pm path`', () => {
  const path = ok('package:/data/app/~~HASH==/dev.averi.lab-HASH==/base.apk\n');

  it('unreachable is unknown, never "missing" and never "put back": get-state failing, past its bound, or not `device`', () => {
    expect(unreachableOf(ok('device\n'))).toBeUndefined();
    expect(unreachableOf(ok('device\r\n'))).toBeUndefined();
    expect(unreachableOf(exit(1, '', 'error: no devices/emulators found'))).toBe('adb get-state: exit 1 error: no devices/emulators found');
    expect(unreachableOf(timedOut)).toBe(`adb get-state: past its bound (exit ${TIMED_OUT})`);
    expect(unreachableOf(ok('offline\n'))).toBe('adb get-state: offline, not device');
    expect(unreachableOf(ok('\n'))).toBe('adb get-state: "", not device');
    expect(unreachableOf({ ...timedOut, code: 0, out: 'device\n' })).toBe('adb get-state: past its bound (exit 0) device');
  });

  it('installed: `pm path` exit 0 naming the package — with its path', () => {
    expect(installedOf(path)).toEqual({ state: 'installed', path: '/data/app/~~HASH==/dev.averi.lab-HASH==/base.apk' });
    expect(installedOf(ok('package:/x/base.apk\r\n'))).toEqual({ state: 'installed', path: '/x/base.apk' });
  });

  it('missing only on `pm path` exit 1 with nothing said', () => {
    expect(installedOf(exit(1))).toEqual({ state: 'missing' });
    expect(installedOf(exit(1, '\n'))).toEqual({ state: 'missing' });
  });

  it('any other `pm path` answer is unknown: exit 1 with words, another exit, past its bound, exit 0 naming no package', () => {
    expect(installedOf(exit(1, '', 'cmd: Failure calling service package'))).toEqual({ state: 'unknown', why: 'pm path: exit 1 cmd: Failure calling service package' });
    expect(installedOf(exit(255))).toEqual({ state: 'unknown', why: 'pm path: exit 255' });
    expect(installedOf({ ...timedOut, code: 1 })).toEqual({ state: 'unknown', why: 'pm path: past its bound (exit 1)' });
    expect(installedOf(ok('\n'))).toEqual({ state: 'unknown', why: 'pm path: exit 0 but no package: line' });
    expect(installedOf(ok('x package:/a/base.apk\n'))).toEqual({ state: 'unknown', why: 'pm path: exit 0 but no package: line' });
  });
});

describe('no device path or serial in a chooser fixture', () => {
  it("every committed chooser fixture is clean: T4's resolver trees and S5's reads", () => {
    const names = readdirSync(BATCH).filter((n) => n.includes('api33'));
    expect(names.length).toBeGreaterThanOrEqual(6);
    for (const text of [...names.map(fixture), resolverXml(), resolverXml(true), withDefaultXml('shared'), withDefaultXml('pair')]) {
      expect(['/data/', '/sdcard', '/storage/', 'emulator-'].filter((p) => text.includes(p))).toEqual([]);
    }
  });
});

describe('the hand lines — each names the exact step and its commands, every word quoted as a shell reads it back (adb words by adb-shell.ts#shellQuote, through chooser-readers.ts#adbLine; host words by shell.ts#shellQuote)', () => {
  const B: HandBase = { serial: 'LAB-1', apk: 'lab dir/installed.apk', then: 'node probe.ts --restore' };

  it('a lab default: uninstall && install of the pulled APK, then the command given (--check\'s exit 1)', () => {
    expect(defaultHand(B)).toBe(
      'D55 (Android): a lab default (mAlways=true) is set — "Always" is never tapped, so it predates the batch or is a defect: adb -s LAB-1 uninstall dev.averi.lab && adb -s LAB-1 install \'lab dir/installed.apk\' (clears it; wipes the lab\'s data); then: node probe.ts --restore',
    );
  });

  it("unknown inside a reinstall: get-state, then `pm path` once adb answers, the install only if it prints nothing", () => {
    expect(unknownInstallHand(B)).toBe(
      "D55 (Android): whether the lab is installed is unknown (interrupted during its reinstall, adb unreachable): once adb answers, adb -s LAB-1 get-state (device), then adb -s LAB-1 shell pm path dev.averi.lab; if it prints nothing, adb -s LAB-1 install 'lab dir/installed.apk'; then: node probe.ts --restore",
    );
  });

  it('missing; not proven the pulled APK; no state to mark dirty; not proven clean; the state not put back', () => {
    expect(missingHand(B)).toBe("D55 (Android): the lab APK is NOT installed: adb -s LAB-1 install 'lab dir/installed.apk'; then: node probe.ts --restore");
    expect(cellsHand(B, 'cells.json', 'its cells.json differs')).toBe(
      "D55 (Android): the installed lab not proven the pulled APK (its cells.json differs): adb -s LAB-1 shell pm path dev.averi.lab, adb -s LAB-1 pull <that path> <a file>, unzip -p <that file> assets/cells.json must equal cells.json; if not, adb -s LAB-1 uninstall dev.averi.lab && adb -s LAB-1 install 'lab dir/installed.apk'; then: node probe.ts --restore",
    );
    expect(stateFileHand(B, 'state dir/state.json', 'missing')).toBe(
      "D55 (Android): no reinstall was done: the probe's state file 'state dir/state.json' was not marked dirty (missing); run the probe's --state first, then clear the default by hand: adb -s LAB-1 uninstall dev.averi.lab && adb -s LAB-1 install 'lab dir/installed.apk'",
    );
    expect(stateFileHand(B, 's.json', 'unreadable')).toContain("the probe's state file s.json was not marked dirty (unreadable); run the probe's --state first");
    expect(stateFileHand(B, 'k=v/s.json', 'missing')).toContain("the probe's state file k=v/s.json was not marked dirty");
    expect(cellsHand(B, 'a=b/cells.json', 'x')).toContain('assets/cells.json must equal a=b/cells.json; if not');
    expect(checkHand("it's")).toBe(
      "D55 (Android): the chooser and the preferred activities not proven put back: adb -s 'it'\\''s' shell dumpsys package preferred (no lab entry with mAlways=true may be left); a chooser in front: adb -s 'it'\\''s' shell input keyevent KEYCODE_BACK",
    );
    expect(stateHand('node probe.ts --restore')).toBe("D55 (Android): the lab's state not put back: node probe.ts --restore");
  });

  it('CHECK_OUTCOME: one table of each exit\'s word, proof, words and hand lines', () => {
    expect(Object.fromEntries(Object.entries(CHECK_OUTCOME).map(([k, v]) => [k, [v.word, v.proven, v.hand(B).length]]))).toEqual({ 0: ['OK', true, 0], 1: ['FAIL', false, 1], 3: ['ERROR', false, 1], 4: ['ERROR', false, 1], 5: ['OK', true, 0], 6: ['WARN', true, 0] });
    expect(CHECK_OUTCOME[0].words('x')).toBe('x');
    expect(CHECK_OUTCOME[5].words('x')).toBe('x');
    expect(CHECK_OUTCOME[6].words('chooser no')).toBe('a last-chosen entry not accepted (mAlways=false: no default; no reinstall clears it, so none is tried — no RESTORE): chooser no');
    expect(CHECK_OUTCOME[1].words('x')).toBe('a lab default (mAlways=true) is set — "Always" is never tapped, so it predates the batch or is a defect: x');
    expect(CHECK_OUTCOME[3].words('x')).toBe('the preferred activities or the focus not proven clean: x');
    expect(CHECK_OUTCOME[4].words('x')).toBe('the chooser is still in front after BACK and HOME: x');
    expect(CHECK_OUTCOME[1].hand(B)).toEqual([defaultHand(B)]);
    expect(CHECK_OUTCOME[3].hand(B)).toEqual([checkHand('LAB-1')]);
    expect(CHECK_OUTCOME[4].hand(B)).toEqual([checkHand('LAB-1')]);
  });

  it('checkWhy is the check line after its word', () => {
    const p = readOf(BLOCK);
    expect(checkLine(launcher, p, [])).toBe(`D55 check: OK — ${checkWhy(launcher, p, [])}`);
  });
});

describe('the readers at their edges', () => {
  it("an entry's blank and space-only lines are its own: mAlways read past them, the text without them", () => {
    const entry = labEntry('false').replace('         mMatch=', '\n   \n         mMatch=');
    const p = readOf(withEntries(entry));
    if (p.state !== 'read') throw new Error('unread');
    expect(p.lab).toHaveLength(1);
    expect(p.lab[0].always).toBe(false);
    expect(p.lab[0].text).toMatch(/^9d3a2b9 dev\.averi\.lab\/\.Twin \| mMatch=0x300000 mAlways=false \| Selected from:/);
  });

  it("an entry of one line (the block's last) has no mAlways: unproven; trailing spaces on an entry or a header line are no other line", () => {
    const p = readOf('Preferred Activities User 0:  \n  Schemes:\n      averilab:\n        9d3a2b9 dev.averi.lab/.Twin  \n');
    expect(p).toEqual({ state: 'read', users: 1, lab: [{ text: '9d3a2b9 dev.averi.lab/.Twin', component: 'dev.averi.lab/.Twin', always: undefined }] });
  });

  it('indented entry lines before any block header are no block\'s (an output cut at its top)', () => {
    expect(readOf(`  Schemes:\n${labEntry('true')}\n${BLOCK}`)).toEqual({ state: 'read', users: 1, lab: [] });
  });

  it("two entries at one indent are two: the first's text stops at the second's line", () => {
    const two = labEntry('false').replace('      averilab:\n', '') + '\n' + labEntry('true', 'dev.averi.lab/.Twin', 'pair').replace('      averilab:\n', '');
    const p = readOf(withEntries(`      averilab:\n${two}`));
    if (p.state !== 'read') throw new Error('unread');
    expect(p.lab.map((e) => [e.always, e.authority])).toEqual([[false, 'shared'], [true, 'pair']]);
    expect(p.lab[0].text).not.toContain('mAlways=true');
  });

  it('a line that only holds a hash and a component after other words, or words after one, is no entry', () => {
    const decoys = '      averilab:\n          note: ab dev.averi.lab/.Twin\n        9d3a2b9 dev.averi.lab/.Twin extra\n';
    expect(readOf(BLOCK.replace('  Schemes:\n', `  Schemes:\n${decoys}`))).toEqual({ state: 'read', users: 1, lab: [] });
  });

  it('an entry text of exactly 200 characters is quoted whole; one more is cut', () => {
    const base = labEntry('false').split('\n').slice(1, 3);
    const text = (filler: string) => [...base, `          ${filler}`].map((l) => l.trim()).join(' | ');
    const fill = 'x'.repeat(200 - text('').length);
    const p = readOf(withEntries(['      averilab:', ...base, `          ${fill}`].join('\n')));
    if (p.state !== 'read') throw new Error('unread');
    expect(p.lab[0].text).toHaveLength(200);
    expect(checkLine(launcher, p, []).endsWith(`| ${fill}`)).toBe(true);
    const q = readOf(withEntries(['      averilab:', ...base, `          ${fill}y`].join('\n')));
    expect(checkLine(launcher, q, [])).toMatch(/x…$/);
  });

  it('chooserOf: the read one\'s chooser; an unread read shows none', () => {
    expect(chooserOf(chooserUp)).toBe('android/com.android.internal.app.ResolverActivity');
    expect(chooserOf(launcher)).toBeUndefined();
    expect(chooserOf({ state: 'unread', why: 'x' })).toBeUndefined();
  });

  it('handlersOf: CRLF; the lines whole — none indented or with words after, a header with words before or after, a count of two digits', () => {
    expect(handlersOf(ok(fixture('query-activities-api33-b10-shared.txt').replace(/\n/g, '\r\n')))).toBe(2);
    expect(handlersOf(ok('No activities found'))).toBe(0);
    expect(handlersOf(ok('No activities found  \n'))).toBe(0);
    expect(handlersOf(ok('x No activities found\n'))).toMatchObject({ why: expect.stringMatching(/no `N activities found:` line/) });
    expect(handlersOf(ok('No activities found yet\n'))).toMatchObject({ why: expect.stringMatching(/no `N activities found:` line/) });
    expect(handlersOf(ok('x 1 activity found:\n    dev.averi.lab/.MainActivity\n'))).toMatchObject({ why: expect.stringMatching(/no `N activities found:` line/) });
    expect(handlersOf(ok('1 activity found: x\n    dev.averi.lab/.MainActivity\n'))).toMatchObject({ why: expect.stringMatching(/no `N activities found:` line/) });
    expect(handlersOf(ok('1 activity found:  \n    dev.averi.lab/.MainActivity  \n'))).toBe(1);
    expect(handlersOf(ok(`12 activities found:\n${'    dev.averi.lab/.MainActivity\n'.repeat(12)}`))).toBe(12);
    expect(handlersOf(ok('1 activity found:\n  x dev.averi.lab/.MainActivity\n    dev.averi.lab/.Twin\n'))).toBe(1);
    expect(handlersOf(ok('1 activity found:\n    dev.averi.lab/.MainActivity extra\n    dev.averi.lab/.Twin\n'))).toBe(1);
  });

  it('an entry-shaped lab line under a later top-level section is no entry of the block', () => {
    expect(readOf(`${BLOCK}Domain verification status:\n  dev.averi.lab:\n        9d3a2b9 dev.averi.lab/.Twin\n         mMatch=0x300000 mAlways=true\n`)).toEqual({ state: 'read', users: 1, lab: [] });
  });
});

describe('defaultHand', () => {

  it("the batch's default hand line unchanged by the cause the live premise gives it: 'predates the batch'", () => {
    const base = { serial: 'emulator-5554', apk: '/run/lab/installed.apk', then: 'the probe --restore' };
    expect(defaultHand(base)).toBe(
      'D55 (Android): a lab default (mAlways=true) is set — "Always" is never tapped, so it predates the batch or is a defect: ' +
        "adb -s emulator-5554 uninstall dev.averi.lab && adb -s emulator-5554 install /run/lab/installed.apk (clears it; wipes the lab's data); then: the probe --restore",
    );
  });
});
