import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as realWait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/**
 * The harness's own recognizer, never the one under test: a src recognizer that fails must turn the rows red, not skip
 * them.
 */

export const PROBE_SWIFT = String.raw`
import Foundation
import Vision
import AppKit

let path = CommandLine.arguments[1]
guard let image = NSImage(contentsOfFile: path), let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    print("ERROR could not read " + path)
    exit(0)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
do {
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
} catch {
    print("ERROR \(error)")
    exit(0)
}
for o in request.results ?? [] { if let c = o.topCandidates(1).first { print(c.string) } }
`;

export interface ProbeOutcome {
  platform: NodeJS.Platform;
  compiler?: { code?: unknown; message: string };
  toolchain?: string;
  run?: { stdout: string } | { error: string };
}

export function ocrSkip(o: ProbeOutcome): string | undefined {
  if (o.platform !== 'darwin') return `the macOS recognizer: this host is ${o.platform}`;
  if (o.compiler !== undefined && o.compiler.code === 'ENOENT') return 'no swiftc on this host (ENOENT)';
  if (visionRefused(o)) return 'Vision answers nilError (it does not run here: a sandbox)';
  return undefined;
}

const visionRefused = (o: ProbeOutcome): boolean => o.run !== undefined && 'stdout' in o.run && /^ERROR .*\bnilError\b/m.test(o.run.stdout);

type HostExec = (cmd: string, args: string[]) => Promise<{ stdout: Buffer; stderr: string }>;

export async function probeRecognizer(exec: HostExec, png: string): Promise<ProbeOutcome> {
  const platform = process.platform;
  if (platform !== 'darwin') return { platform };
  let toolchain: string;
  try {
    toolchain = (await exec('swiftc', ['--version'])).stdout.toString('utf8');
  } catch (e) {
    return { platform, compiler: { code: (e as { code?: unknown }).code, message: e instanceof Error ? e.message : String(e) } };
  }
  const key = createHash('sha256').update(PROBE_SWIFT).update(toolchain).digest('hex').slice(0, 16);
  const dir = join(tmpdir(), 'averi-golden-ocr-probe');
  const binary = join(dir, `probe-${key}`);
  try {
    if (!existsSync(binary)) {
      await mkdir(dir, { recursive: true });
      // A pid is not unique across sandboxes sharing a temp dir, and two builds on one source truncate each other
      // mid-compile: rename is the only publishing step.
      const staging = `${binary}.${process.pid}.${randomUUID()}`;
      const source = `${staging}.swift`;
      try {
        await writeFile(source, PROBE_SWIFT);
        try {
          await exec('swiftc', ['-O', '-o', staging, source]);
          await rename(staging, binary);
        } catch (e) {
          await rm(staging, { force: true }).catch(() => {});
          throw e;
        }
      } finally {
        await rm(source, { force: true }).catch(() => {});
      }
    }
    return { platform, toolchain, run: { stdout: (await exec(binary, [png])).stdout.toString('utf8') } };
  } catch (e) {
    return { platform, toolchain, run: { error: e instanceof Error ? e.message : String(e) } };
  }
}

/** Any committed screenshot: only whether Vision runs at all is asked of it. */
const OCR_PROBE_PNG = fileURLToPath(new URL('../../tests/fixtures/truth/ios-iphone17-ios27/form-basic.png', import.meta.url));

/** Under load Vision now and then refuses a process it reads for a moment later; a sandbox refuses every time. */
export async function probeHarness(exec: HostExec): Promise<ProbeOutcome> {
  let outcome = await probeRecognizer(exec, OCR_PROBE_PNG);
  for (const ms of REFUSAL_WAITS_MS) {
    if (!visionRefused(outcome)) break;
    // Not util/sleep.ts: golden's virtual clock makes that one return at once.
    await realWait(ms);
    outcome = await probeRecognizer(exec, OCR_PROBE_PNG);
  }
  return outcome;
}
const REFUSAL_WAITS_MS = [250, 1000] as const;

export function ocrDecision(why: string | undefined, env: Record<string, string | undefined>): { ask: true } | { ask: false; skip: string } {
  if (why === undefined) return { ask: true };
  if (env.GOLDEN_OCR === 'require') throw new Error(`GOLDEN_OCR=require, but the ocr rows cannot be asked here: ${why}`);
  return { ask: false, skip: why };
}
