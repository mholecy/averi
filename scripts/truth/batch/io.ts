import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Nothing here removes or empties a file: a run's evidence is never deleted. Synchronous, so that a step line is on
 * disk before the next step starts.
 */
export interface BatchFs {
  /** A dangling symlink exists too. */
  exists(path: string): boolean;
  read(path: string): string | undefined;
  list(dir: string): string[];
  mkdirExclusive(path: string): void;
  createExclusive(path: string, text: string): void;
  append(path: string, text: string): void;
  /** Undefined when done, else why not. */
  linkLatest(link: string, target: string): string | undefined;
  replace(path: string, text: string): void;
  withAppend<T>(path: string, use: (fd: number) => T): T;
  /** A missing tail is kept as written. */
  real(path: string): string;
}

export const isEexist = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'EEXIST';

export const nodeFs: BatchFs = {
  exists(path) {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  },
  read(path) {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  },
  list(dir) {
    try {
      return readdirSync(dir).sort();
    } catch {
      return [];
    }
  },
  mkdirExclusive(path) {
    mkdirSync(dirname(path), { recursive: true });
    mkdirSync(path);
  },
  createExclusive(path, text) {
    writeFileSync(path, text, { flag: 'wx' });
  },
  append(path, text) {
    appendFileSync(path, text);
  },
  linkLatest(link, target) {
    let isLink = true;
    try {
      isLink = lstatSync(link).isSymbolicLink();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return `the link could not be checked (${(e as Error).message})`;
    }
    if (!isLink) return 'a file, not a link, is there';
    // Renamed over the old link: replaced in one step, never removed first.
    const fresh = `${link}.${process.pid}.new`;
    try {
      symlinkSync(target, fresh);
      renameSync(fresh, link);
    } catch (e) {
      return `the link could not be made (${(e as Error).message})`;
    }
    return undefined;
  },
  withAppend(path, use) {
    const fd = openSync(path, 'a');
    try {
      return use(fd);
    } finally {
      closeSync(fd);
    }
  },
  replace(path, text) {
    // Checked first, so nothing is written beside a folder that the rename would refuse to replace.
    if (this.exists(path) && !lstatSync(path).isFile()) throw new Error(`${path} is no file: not replaced`);
    const fresh = `${path}.${process.pid}.new`;
    writeFileSync(fresh, text, { flag: 'wx' });
    renameSync(fresh, path);
  },
  real(path) {
    const abs = resolve(path);
    try {
      // `.native` gives the on-disk case: on a case-folding filesystem one folder named in two cases resolves the same.
      return realpathSync.native(abs);
    } catch {
      const parent = dirname(abs);
      return parent === abs ? abs : join(this.real(parent), basename(abs));
    }
  },
};

export function freshIn(fs: BatchFs, dir: string, name: string): string {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let path = join(dir, name);
  for (let n = 2; fs.exists(path); n++) path = join(dir, `${stem}-${n}${ext}`);
  return path;
}
