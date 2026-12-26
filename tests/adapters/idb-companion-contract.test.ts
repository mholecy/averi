import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exec, ExecError, type ExecFn } from '../../src/adapters/exec.js';
import { companionTrouble } from '../../src/adapters/idb-companion.js';
import { runIdb } from '../../src/adapters/idb.js';
import { idbInterpreter } from '../../src/adapters/idb-helper.js';

// Runs the real fb-idb over a registry of its own: fb-idb keeps one per host, named by constants read at the CLI's
// import.

const found = await idbInterpreter(process.env);
const UDID = '8AAFA36B-9D69-4E99-B39B-B9330D43A76C';
const OTHER = 'A9EC33DE-F20F-40D4-91F3-811203BE809C';
const entry = (udid: string) => ({ udid, is_local: true, pid: 999_999, path: `/averi-no-such-folder/${udid}_companion.sock` });

/**
 * probe prints REACHED in place of every HID command's body; probe-client also hands out a client without connecting.
 */
const CLI = String.raw`
import sys
root, mode = sys.argv[1], sys.argv[2]
import idb.common.constants as c
c.BASE_IDB_FILE_PATH = root
c.IDB_PID_PATH = root + '/pid'
c.IDB_LOGS_PATH = root + '/logs'
c.IDB_STATE_FILE_PATH = root + '/state'
import idb.cli.main as m
if mode.startswith('probe'):
    import idb.cli.commands.hid as hid
    from idb.cli import ClientCommand
    async def reached(self, args, client):
        print('REACHED')
    for k in list(vars(hid).values()):
        if isinstance(k, type) and issubclass(k, ClientCommand) and k is not ClientCommand:
            k.run_with_client = reached
if mode == 'probe-client':
    from idb.grpc.client import Client
    from idb.utils.contextlib import asynccontextmanager
    class Stub:
        address = None
    @asynccontextmanager
    async def build(address, logger, **kw):
        yield Stub()
    Client.build = build
import asyncio
sys.argv = ['idb'] + sys.argv[3:]
sys.exit(asyncio.new_event_loop().run_until_complete(m.gen_main(sys.argv[1:])))
`;

const HID = [
  ['ui', 'tap', '1', '1'],
  ['ui', 'tap', '1', '1', '--duration', '0.8'],
  ['ui', 'swipe', '200', '700', '200', '176', '--duration', '0.3'],
  ['ui', 'key-sequence', '42', '42'],
  ['ui', 'key', '40'],
  ['ui', 'button', 'HOME'],
  ['ui', 'text', '--', 'a'],
];

describe.skipIf(found === undefined)('fb-idb on a registry entry whose companion\'s socket file is gone (real fb-idb, a registry of the test\'s own)', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'averi-idb-registry-'));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));
  beforeEach(() => writeFile(join(root, 'state'), JSON.stringify([entry(UDID), entry(OTHER)])));
  const registered = async () => (JSON.parse(await readFile(join(root, 'state'), 'utf8')) as { udid: string }[]).map((e) => e.udid);

  const over = (mode: string, calls: string[] = []): ExecFn => (cmd, args, opts) => {
    if (cmd !== 'idb') return exec(cmd, args, opts);
    calls.push(args.join(' '));
    return exec(found!.python, ['-c', CLI, root, mode, ...args], opts);
  };
  const outcome = (mode: string, args: string[]) =>
    over(mode)('idb', args, { timeoutMs: 20_000 }).then(
      (r) => ({ code: 0 as number | null, out: r.stdout.toString(), stderr: r.stderr }),
      (e: ExecError) => ({ code: e.exitCode, out: e.stdout.toString(), stderr: e.stderr }),
    );

  it.each(HID.map((a) => [a.slice(0, 2).join(' '), a]))('raises before a client exists, so no event was sent — %s', async (_, args) => {
    const at = args.indexOf('--');
    const argv = at === -1 ? [...args, '--udid', UDID] : [...args.slice(0, at), '--udid', UDID, ...args.slice(at)];
    const dead = await outcome('probe', argv);
    expect(dead).toMatchObject({ code: 1, out: '' });
    expect(companionTrouble(dead.stderr)).toBe('unlinked');
    // The control: given a client, the same command does reach its body.
    expect(await outcome('probe-client', argv)).toMatchObject({ code: 0, out: 'REACHED\n' });
  }, 60_000);

  it('says so nowhere but while it connects: one place in fb-idb raises the text, before it hands out the client', async () => {
    const { stdout } = await exec(found!.python, ['-c', String.raw`
import sys, os, inspect, idb, json
from idb.grpc.client import Client
text = 'Failed to connect to companion at address'
files = [os.path.join(d, f) for d, _, fs in os.walk(os.path.dirname(idb.__file__)) for f in fs if f.endswith('.py')]
source = inspect.getsource(Client.build)
print(json.dumps([sum(open(f, encoding='utf-8').read().count(text) for f in files), source.count(text), source.count('yield '), source.index(text) < source.index('yield ')]))
`], { timeoutMs: 20_000 });
    expect(JSON.parse(stdout.toString())).toEqual([1, 1, 1, true]);
  }, 30_000);

  it('leaves the entry in the registry, so every later call fails alike — a read too', async () => {
    for (const args of [['ui', 'tap', '1', '1'], ['ui', 'describe-all', '--json'], ['screenshot', '-']]) {
      expect(companionTrouble((await outcome('plain', [...args, '--udid', UDID])).stderr)).toBe('unlinked');
    }
    expect(await registered()).toEqual([UDID, OTHER]);
  }, 60_000);

  it('`idb disconnect <udid>` clears that entry alone, and is no failure when there is none', async () => {
    expect(await outcome('plain', ['disconnect', UDID])).toMatchObject({ code: 0 });
    expect(await registered()).toEqual([OTHER]);
    expect(await outcome('plain', ['disconnect', UDID])).toMatchObject({ code: 0 });
  }, 60_000);

  it('runIdb through it: the entry is cleared once and the second run no longer meets it', async () => {
    const calls: string[] = [];
    // Not a companion: the second run fails to start one, never at the entry.
    const cli = over('plain', calls);
    const noCompanion: ExecFn = (cmd, args, opts) => cli(cmd, cmd === 'idb' && args[0] !== 'disconnect' ? ['--companion-path', '/usr/bin/false', ...args] : args, opts);
    const e = await runIdb(noCompanion, UDID, ['ui', 'tap', '1', '1']).then(() => undefined, (err: unknown) => err as ExecError);
    expect(e).toBeInstanceOf(ExecError);
    expect(companionTrouble(e!.stderr)).toBeUndefined();
    expect(calls).toEqual([
      `--companion-path /usr/bin/false ui tap 1 1 --udid ${UDID}`,
      `disconnect ${UDID}`,
      `--companion-path /usr/bin/false ui tap 1 1 --udid ${UDID}`,
    ]);
    expect(await registered()).toEqual([OTHER]);
  }, 60_000);
});
