import { spawnSync } from 'node:child_process';
import type { ExecFn, ExecResult } from '../../src/adapters/exec.js';

/**
 * A real shell parses the line as the device does, so an unquoted `&` cuts the command here too. Host `/bin/sh` stands
 * in for Android's mksh: brace expansion is not POSIX, so that case only bites where `/bin/sh` is bash (macOS).
 */
const DEVICE_COMMANDS = [
  'am', 'pm', 'monkey', 'input', 'pidof', 'dumpsys', 'grep', 'wm', 'getprop', 'screencap', 'gzip', 'uiautomator',
];
const ARG_SEP = '\x1f';
const RECORD_SEP = '\x1e';
const NO_PATH = '/nonexistent-averi-device-sh';
const PRELUDE = [
  `rec() { for a; do printf '%s\\037' "$a"; done; printf '\\036'; }`,
  ...DEVICE_COMMANDS.map((c) => (c === 'pidof' ? `${c}() { rec ${c} "$@"; return 1; }` : `${c}() { rec ${c} "$@"; }`)),
].join('\n');

export function runOnDeviceSh(line: string): string[][] {
  const result = spawnSync('/bin/sh', ['-c', `${PRELUDE}\n${line}`], { timeout: 5_000, env: { PATH: NO_PATH } });
  if (result.error) throw result.error;
  const stderr = result.stderr.toString('utf8');
  if (stderr !== '') throw new Error(`the device sh ran something it should not have: ${stderr.trim()} (line: ${line})`);
  const out = result.stdout.toString('utf8');
  const stray = out.split(RECORD_SEP).pop();
  // Anything after the last record came from an injected command: kept, so the diff shows it.
  const records = out.split(RECORD_SEP).slice(0, -1).map((r) => r.split(ARG_SEP).slice(0, -1));
  return stray ? [...records, ['<stray output>', stray]] : records;
}

/**
 * adb's own `escape_arg` (adb_utils.cpp), written out independently of src/adapters/adb-shell.ts so the fake models
 * adb, not the code under test.
 */
function adbEscapeArg(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * adb joins the arguments after `shell` unescaped; after `exec-out` it sends the first as is and escapes each further
 * one (commandline.cpp).
 */
export function deviceShExec(reply: (argv: string[]) => Partial<ExecResult> = () => ({})) {
  const commands: string[][] = [];
  const adbArgv: string[][] = [];
  const fn: ExecFn = async (_cmd, args) => {
    adbArgv.push(args);
    const rest = args[0] === '-s' ? args.slice(2) : args;
    const line = rest[0] === 'shell'
      ? rest.slice(1).join(' ')
      : rest[0] === 'exec-out'
        ? [rest[1], ...rest.slice(2).map(adbEscapeArg)].join(' ')
        : undefined;
    if (line !== undefined) for (const argv of runOnDeviceSh(line)) commands.push(argv);
    const answer = reply(rest);
    return { stdout: answer.stdout ?? Buffer.alloc(0), stderr: answer.stderr ?? '' };
  };
  return { fn, commands, adbArgv };
}
