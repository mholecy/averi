import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as fsp from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTAINER_METADATA, FRESH_CONTAINER_DIRS, isAppDataContainer, resetDataContainer } from '../../src/adapters/ios-data-container.js';

// Passed through, so a test can list an entry that is gone by the time it is removed.
vi.mock('node:fs/promises', async (actual) => {
  const m = await actual<typeof import('node:fs/promises')>();
  return { ...m, readdir: vi.fn(m.readdir) };
});

async function tree(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix === '' ? e.name : `${prefix}/${e.name}`;
    if (e.isDirectory()) out.push(`${rel}/`, ...(await tree(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

const FRESH = ['Documents/', 'Library/', 'Library/Caches/', 'Library/Preferences/', 'SystemData/', 'tmp/'];

describe('resetDataContainer — clearState leaves the data container as a fresh install has it (A44, ADR 0047)', () => {
  let container: string;
  beforeEach(async () => {
    container = await mkdtemp(join(tmpdir(), 'averi-test-container-'));
  });
  afterEach(async () => {
    await rm(container, { recursive: true, force: true });
  });

  it('the fresh layout is the standard folders, Library/Caches and Library/Preferences among them', () => {
    expect([...FRESH_CONTAINER_DIRS]).toEqual(['Documents', 'Library/Caches', 'Library/Preferences', 'SystemData', 'tmp']);
    expect(CONTAINER_METADATA).toBe('.com.apple.mobile_container_manager.metadata.plist');
  });

  it('a container holding Documents/x: Documents/ stays, empty — an app that writes into it without creating it still can', async () => {
    await mkdir(join(container, 'Documents'));
    await writeFile(join(container, 'Documents', 'x'), 'state');
    await resetDataContainer(container);
    expect((await stat(join(container, 'Documents'))).isDirectory()).toBe(true);
    expect(await readdir(join(container, 'Documents'))).toEqual([]);
  });

  it('every app write goes, at any depth and in every folder; the fresh layout is what is left', async () => {
    for (const d of ['Documents/deep/er', 'Library/Preferences', 'Library/Caches/img', 'Library/Application Support', 'Library/SplashBoard', 'SystemData/x', 'tmp']) {
      await mkdir(join(container, d), { recursive: true });
    }
    await writeFile(join(container, 'Documents/deep/er/f.json'), '{}');
    await writeFile(join(container, 'Library/Preferences/dev.averi.lab.plist'), 'p');
    await writeFile(join(container, 'Library/Caches/img/a.png'), 'a');
    await writeFile(join(container, 'tmp/t'), 't');
    await mkdir(join(container, 'AppMadeFolder'));
    await writeFile(join(container, 'stray'), 's');
    await resetDataContainer(container);
    expect(await tree(container)).toEqual(FRESH);
  });

  it('the container manager\'s metadata plist is kept, untouched: it is the container\'s own, not the app\'s', async () => {
    await writeFile(join(container, CONTAINER_METADATA), 'identity');
    await writeFile(join(container, '.other-dotfile'), 'app');
    await resetDataContainer(container);
    expect(await tree(container)).toEqual([CONTAINER_METADATA, ...FRESH].sort());
    expect(await readFile(join(container, CONTAINER_METADATA), 'utf8')).toBe('identity');
  });

  it('an entry named as a folder but not one (a file `Library`) is replaced by the folder', async () => {
    await writeFile(join(container, 'Library'), '');
    await writeFile(join(container, 'tmp'), '');
    await resetDataContainer(container);
    expect(await tree(container)).toEqual(FRESH);
  });

  it('an entry gone between the listing and its removal (the system writing beside the wipe) is no failure', async () => {
    await writeFile(join(container, 'stray'), 's');
    vi.mocked(fsp.readdir).mockResolvedValueOnce(['vanished', 'stray'] as never);
    await expect(resetDataContainer(container)).resolves.toBeUndefined();
    expect(await tree(container)).toEqual(FRESH);
  });

  it('an empty container gets the fresh layout', async () => {
    await resetDataContainer(container);
    expect(await tree(container)).toEqual(FRESH);
  });
});

describe('resetDataContainer — a wipe that fails', () => {
  let container: string;
  beforeEach(async () => {
    container = await mkdtemp(join(tmpdir(), 'averi-test-container-'));
  });
  afterEach(async () => {
    await chmod(join(container, 'Documents'), 0o700).catch(() => undefined);
    await rm(container, { recursive: true, force: true });
  });

  it('half-way: the error says first that the data may be partly deleted, then why', async () => {
    await mkdir(join(container, 'Documents'));
    await writeFile(join(container, 'Documents', 'x'), 'state');
    await chmod(join(container, 'Documents'), 0o500);
    const failure = (await resetDataContainer(container).catch((e: unknown) => e)) as Error;
    expect(failure.message).toMatch(/^the wipe failed half-way, so the app's data may be partly deleted: EACCES: /);
    expect((failure.cause as NodeJS.ErrnoException).code).toBe('EACCES');
  });

  it('before anything was deleted: the error is left as it is', async () => {
    await expect(resetDataContainer(join(container, 'gone'))).rejects.toThrow(/^ENOENT/);
  });
});

describe('isAppDataContainer — clearState deletes only under this simulator\'s app data containers (A44 review)', () => {
  const U = 'D8DACDE6-1111-2222-3333-444455556666';
  const G = '95E78B94-6D6B-4B15-8D47-45D88DDC2ABD';
  const root = `/Users/me/Library/Developer/CoreSimulator/Devices/${U}/data/Containers/Data/Application`;

  it('a container of this simulator, its UDID in either case, a trailing slash or none', () => {
    expect(isAppDataContainer(`${root}/${G}`, U)).toBe(true);
    expect(isAppDataContainer(`${root}/${G}/`, U)).toBe(true);
    expect(isAppDataContainer(`${root}/${G}`, U.toLowerCase())).toBe(true);
  });

  it('refused: another simulator, another kind of container, the folder above, a deeper one, dot segments, a relative path', () => {
    expect(isAppDataContainer(root.replace(U, '37956039-94EA-4F51-93E5-94F7723A4578') + `/${G}`, U)).toBe(false);
    expect(isAppDataContainer(root.replace('/Data/Application', '/Bundle/Application') + `/${G}`, U)).toBe(false);
    expect(isAppDataContainer(root, U)).toBe(false);
    expect(isAppDataContainer(`${root}/${G}/Documents`, U)).toBe(false);
    expect(isAppDataContainer(`${root}/..`, U)).toBe(false);
    expect(isAppDataContainer(`${root}/${G}/../..`, U)).toBe(false);
    expect(isAppDataContainer(`/Users/me/../../tmp/x/${U}/data/Containers/Data/Application/${G}`, U)).toBe(false);
    expect(isAppDataContainer(`/Users/me/./${U}/data/Containers/Data/Application/${G}`, U)).toBe(false);
    expect(isAppDataContainer(`Devices/${U}/data/Containers/Data/Application/${G}`, U)).toBe(false);
    expect(isAppDataContainer('/', U)).toBe(false);
    expect(isAppDataContainer('', U)).toBe(false);
  });

  it('the UDID is matched literally, never as a pattern', () => {
    expect(isAppDataContainer(`${root}/${G}`.replace(U, 'D8DACDE6X1111-2222-3333-444455556666'), 'D8DACDE6.1111-2222-3333-444455556666')).toBe(false);
  });
});
