import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isMain } from './is-main.js';
import { jvmDirs } from './truth/batch/lab-lines.js';

/**
 * Builds the Android reader (src/adapters/android-reader/AveriReader.java) and writes the module that ships it,
 * src/adapters/android-reader-jar.ts: `npm run build:android-reader`, after every change of the Java source. It needs a
 * JDK and the Android SDK's build tools; averi's users need neither. tests/adapters/android-reader-jar.test.ts fails
 * while the module was built from another source, and builds it again to compare the bytes where the host has the tools.
 */

export const READER_SOURCE = fileURLToPath(new URL('../src/adapters/android-reader/AveriReader.java', import.meta.url));
const MODULE = fileURLToPath(new URL('../src/adapters/android-reader-jar.ts', import.meta.url));

/** The newest of an SDK folder's entries by their version (`android-37.0`, `36.0.0`), or undefined. */
export function newest(names: readonly string[]): string | undefined {
  const version = (n: string) => (n.match(/\d+/g) ?? []).map(Number);
  return names
    .filter((n) => /^(android-)?\d+(\.\d+)*$/.test(n))
    .sort((a, b) => {
      const [x, y] = [version(a), version(b)];
      for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    })
    .pop();
}

/** The JDK d8 and javac run under: JAVA_HOME when it holds a javac, else the first of version 11 or newer in the JVM folders. */
export function jdkHome(javaHome: string | undefined, dirs: readonly string[], list: (dir: string) => readonly string[], has: (path: string) => boolean): string | undefined {
  const homes = dirs.flatMap((dir) => list(dir).filter((n) => n.endsWith('.jdk') && Number(/\d+/.exec(n)?.[0]) >= 11).sort().map((n) => join(dir, n, 'Contents', 'Home')));
  return [...(javaHome ? [javaHome] : []), ...homes].find((home) => has(join(home, 'bin', 'javac')));
}

const listed = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

type Run = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ stdout: string; stderr: string }>;
export const runTool: Run = (file, args, env) => promisify(execFile)(file, args, { env, timeout: 120_000 });

/** What a build runs with: `named` is written into the module, since another javac or d8 may give the same source other bytes. */
export interface Tools {
  sdk: string;
  platform: string;
  tools: string;
  jdk: string;
  under: NodeJS.ProcessEnv;
  named: string;
}

/** This host's tools, or a throw that says which is missing. */
export async function buildTools(run: Run = runTool, env: NodeJS.ProcessEnv = process.env): Promise<Tools> {
  const sdk = env.ANDROID_HOME || join(homedir(), 'Library', 'Android', 'sdk');
  const [platform, tools] = [newest(listed(join(sdk, 'platforms'))), newest(listed(join(sdk, 'build-tools')))];
  if (platform === undefined || tools === undefined) throw new Error('the Android SDK has no platform or no build-tools: the reader cannot be built');
  const jdk = jdkHome(env.JAVA_HOME, jvmDirs(homedir()), listed, existsSync);
  if (jdk === undefined) throw new Error('no JDK of version 11 or newer: the reader cannot be built');
  const under = { ...env, JAVA_HOME: jdk, PATH: `${join(jdk, 'bin')}:${env.PATH ?? ''}` };
  const javac = await run(join(jdk, 'bin', 'javac'), ['-version'], under);
  return { sdk, platform, tools, jdk, under, named: `${/javac \S+/.exec(javac.stdout + javac.stderr)?.[0] ?? 'an unnamed javac'}, build-tools ${tools}, ${platform}` };
}

/** The reader compiled and dexed into `out`: the jar app_process loads. */
export async function buildReader(out: string, { sdk, platform, tools, jdk, under }: Tools, run: Run = runTool): Promise<string> {
  const android = join(sdk, 'platforms', platform, 'android.jar');
  const classes = join(out, 'classes');
  const jar = join(out, 'averi-reader.jar');
  mkdirSync(classes, { recursive: true });
  await run(join(jdk, 'bin', 'javac'), ['--release', '11', '-nowarn', '-cp', android, '-d', classes, READER_SOURCE], under);
  const compiled = readdirSync(classes, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.class')).map((f) => join(classes, f));
  await run(join(sdk, 'build-tools', tools, 'd8'), ['--min-api', '33', '--lib', android, '--output', jar, ...compiled], under);
  if (!existsSync(jar)) throw new Error('d8 left no jar');
  return jar;
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The module that carries `jar`, built from `source` with the tools `named`. */
export const readerModule = (source: Buffer, jar: Buffer, named: string): string => `/**
 * GENERATED by scripts/build-android-reader.ts (\`npm run build:android-reader\`) from
 * src/adapters/android-reader/AveriReader.java: change that file, never this one. The reader's dexed jar as base64: the
 * package ships \`dist/\` alone, and tsc copies no jar into it.
 */

/** The source it was built from. */
export const READER_SOURCE_SHA256 = '${sha256(source)}';
/** What it was built with. */
export const READER_BUILT_WITH = '${named}';
/** The jar's bytes: its name on the device holds this, and the pushed file is checked against it. */
export const READER_JAR_SHA256 = '${sha256(jar)}';
export const READER_JAR_BASE64 = '${jar.toString('base64')}';
`;

async function main(): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'averi-reader-build-'));
  try {
    const tools = await buildTools();
    const jar = await buildReader(out, tools);
    writeFileSync(MODULE, readerModule(readFileSync(READER_SOURCE), readFileSync(jar), tools.named));
    console.log(`${MODULE}: ${readFileSync(jar).length} bytes of jar`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) await main();
