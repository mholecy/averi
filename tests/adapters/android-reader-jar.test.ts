import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildReader, buildTools, jdkHome, newest, READER_SOURCE, sha256 } from '../../scripts/build-android-reader.js';
import { READER_BUILT_WITH, READER_JAR_BASE64, READER_JAR_SHA256, READER_SOURCE_SHA256 } from '../../src/adapters/android-reader-jar.js';

describe('the shipped reader', () => {
  it('was built from the Java source as it is: else run `npm run build:android-reader`', () => {
    expect(sha256(readFileSync(READER_SOURCE))).toBe(READER_SOURCE_SHA256);
  });

  it('is what the source builds to, byte for byte', { timeout: 120_000 }, async (ctx) => {
    let tools;
    try {
      tools = await buildTools();
    } catch (e) {
      return ctx.skip(`the jar is not built again here: ${(e as Error).message}`);
    }
    if (tools.named !== READER_BUILT_WITH) return ctx.skip(`the jar is not built again here: this host has ${tools.named}, the jar was built with ${READER_BUILT_WITH}`);
    const out = mkdtempSync(join(tmpdir(), 'averi-reader-check-'));
    try {
      expect(sha256(readFileSync(await buildReader(out, tools)))).toBe(READER_JAR_SHA256);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('carries the jar its hash names, a zip of dex', () => {
    const jar = Buffer.from(READER_JAR_BASE64, 'base64');
    expect(sha256(jar)).toBe(READER_JAR_SHA256);
    expect(jar.subarray(0, 2).toString()).toBe('PK');
    expect(jar.includes('classes.dex')).toBe(true);
  });
});

describe('what the build runs under', () => {
  it('the newest of an SDK’s folders by number, a preview left out', () => {
    expect(newest(['android-36', 'android-37.0', 'android-9', 'android-Baklava'])).toBe('android-37.0');
    expect(newest(['35.0.0', '36.0.0', '37.0.0-rc1'])).toBe('36.0.0');
    expect(newest([])).toBeUndefined();
  });

  it('JAVA_HOME when it is a JDK, else the first of 11 or newer', () => {
    const list = () => ['zulu-21.jdk', 'zulu-17.jdk', 'zulu-8.jdk'];
    const has = (path: string) => !path.startsWith('/jre');
    expect(jdkHome('/jdk', ['/jvms'], list, has)).toBe('/jdk');
    expect(jdkHome('/jre', ['/jvms'], list, has)).toBe('/jvms/zulu-17.jdk/Contents/Home');
    expect(jdkHome(undefined, ['/jvms'], () => ['zulu-8.jdk'], has)).toBeUndefined();
  });
});
