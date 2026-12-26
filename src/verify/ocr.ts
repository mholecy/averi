import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec as defaultExec, ExecError, type ExecFn } from '../adapters/exec.js';
import { errorMessage } from '../util/error-message.js';

/** In PNG pixels. */
export interface OcrRegion {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** In PNG pixels, origin top-left. */
export interface OcrLine {
  text: string;
  confidence: number;
  x: number;
  y: number;
  w: number;
  /** The glyphs' extent, not the line box. */
  h: number;
}

export interface OcrRegionResult {
  id: string;
  lines: OcrLine[];
  error?: string;
}

export interface OcrEngine {
  /** A rejection with `OcrUnavailableError` is permanent for this engine; any other is one failed read. */
  recognize(png: Buffer, regions: OcrRegion[]): Promise<OcrRegionResult[]>;
}

export class OcrUnavailableError extends Error {}

/** Vision read every measured UI string at 1.0. */
const MIN_OCR_CONFIDENCE = 0.5;

export function ocrUnavailableReason(): string | undefined {
  return process.platform === 'darwin'
    ? undefined
    : `OCR needs the macOS Vision framework (this host is ${process.platform})`;
}

export type OcrEngineChoice =
  | { engine: OcrEngine; unavailable?: undefined }
  | { engine?: undefined; unavailable: string };

export function ocrEngineFor(override?: OcrEngine): OcrEngineChoice {
  if (override !== undefined) return { engine: override };
  const unavailable = ocrUnavailableReason();
  return unavailable === undefined ? { engine: new VisionOcr() } : { unavailable };
}

/** Embedded, so that it ships inside dist/ without a build step. */
const RECOGNIZER_SWIFT = String.raw`
import Foundation
import Vision
import AppKit

struct Region: Decodable { let id: String; let x: Int; let y: Int; let w: Int; let h: Int }
struct Request: Decodable { let png: String; let regions: [Region] }
struct Line: Encodable { let text: String; let confidence: Double; let x: Int; let y: Int; let w: Int; let h: Int }
struct RegionResult: Encodable { let id: String; let lines: [Line]; let error: String? }
struct Response: Encodable { let results: [RegionResult] }

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(2)
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let request = try? JSONDecoder().decode(Request.self, from: input) else {
    fail("ocr: could not decode the JSON request on stdin")
}
guard let image = NSImage(contentsOfFile: request.png),
      let full = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fail("ocr: could not read image at " + request.png)
}

var results: [RegionResult] = []
for region in request.regions {
    let box = CGRect(x: region.x, y: region.y, width: region.w, height: region.h)
    guard region.w > 0, region.h > 0, let cropped = full.cropping(to: box) else {
        results.append(RegionResult(id: region.id, lines: [], error: "region outside the screenshot"))
        continue
    }
    let request0 = VNRecognizeTextRequest()
    request0.recognitionLevel = .accurate
    // UI copy is not prose: correction rewrites token-shaped and truncated strings.
    request0.usesLanguageCorrection = false
    request0.recognitionLanguages = ["en-US"]
    do {
        try VNImageRequestHandler(cgImage: cropped, options: [:]).perform([request0])
    } catch {
        results.append(RegionResult(id: region.id, lines: [], error: "recognizer failed: \(error)"))
        continue
    }
    var lines: [Line] = []
    for observation in (request0.results ?? []) {
        guard let best = observation.topCandidates(1).first else { continue }
        let b = observation.boundingBox // normalized, origin bottom-left, relative to the CROP
        lines.append(Line(
            text: best.string,
            confidence: Double(best.confidence),
            x: region.x + Int((b.minX * CGFloat(cropped.width)).rounded()),
            y: region.y + Int(((1 - b.maxY) * CGFloat(cropped.height)).rounded()),
            w: Int((b.width * CGFloat(cropped.width)).rounded()),
            h: Int((b.height * CGFloat(cropped.height)).rounded())
        ))
    }
    // Deterministic reading order; Vision's own order is not guaranteed.
    lines.sort { $0.y != $1.y ? $0.y < $1.y : $0.x < $1.x }
    results.append(RegionResult(id: region.id, lines: lines, error: nil))
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
FileHandle.standardOutput.write(try encoder.encode(Response(results: results)))
`;

const COMPILE_TIMEOUT_MS = 180_000;
const RECOGNIZE_TIMEOUT_MS = 120_000;

/** A spawn refused for want of resources carries EAGAIN in its message only. */
const probeDidNotAnswer = (e: unknown): boolean =>
  (e instanceof ExecError && e.didNotAnswer) || /\bEAGAIN\b/.test(errorMessage(e));

/** Only the compiler's answer is kept, for the whole process: a compiler installed later needs a restart of averi. */
const toolchainProbes = new WeakMap<ExecFn, Promise<string>>();

function swiftToolchain(exec: ExecFn): Promise<string> {
  let probe = toolchainProbes.get(exec);
  if (probe === undefined) {
    probe = probeSwiftToolchain(exec).catch((e: unknown) => {
      if (!(e instanceof OcrUnavailableError)) toolchainProbes.delete(exec);
      throw e;
    });
    toolchainProbes.set(exec, probe);
  }
  return probe;
}

async function probeSwiftToolchain(exec: ExecFn): Promise<string> {
  try {
    const { stdout } = await exec('swiftc', ['--version']);
    return stdout.toString('utf8');
  } catch (e) {
    // One line: the reason ends up inside an assert's one-line sentence.
    const cause = errorMessage(e).replace(/\s*\n\s*/g, ' — ');
    if (probeDidNotAnswer(e)) {
      throw new Error(`the Swift compiler probe (\`swiftc --version\`) did not answer: ${cause}`);
    }
    throw new OcrUnavailableError(
      'OCR needs the Swift compiler: `swiftc --version` failed — install the Xcode Command Line ' +
        `Tools (xcode-select --install), then restart averi. Underlying error: ${cause}`,
    );
  }
}

/**
 * What lies in it is executed, and without $TMPDIR its parent is the world-writable /tmp. The link's owner is asked
 * too: another user could turn their link elsewhere after the check.
 */
async function ownFolder(dir: string): Promise<void> {
  await mkdir(dir, { mode: 0o700 }).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  });
  const refuse = (why: string): never => {
    throw new Error(`${dir} ${why}, so averi neither runs a recognizer from it nor compiles one into it: remove it and retry`);
  };
  const there = await lstat(dir);
  const folder = await stat(dir).catch(() => undefined);
  if (folder?.isDirectory() !== true) return refuse('is no folder');
  if (![there, folder].every(isOwn)) return refuse('belongs to another user');
  await chmod(dir, 0o700);
}

const isOwn = ({ uid }: { uid: number }): boolean => uid === process.geteuid?.();

function isOwnFile(path: string): boolean {
  const there = lstatSync(path, { throwIfNoEntry: false });
  return there !== undefined && there.isFile() && isOwn(there);
}

/** In flight only: the cache is the binary on disk. */
const compilesInFlight = new Map<string, Promise<string>>();

async function compileRecognizer(exec: ExecFn, binary: string): Promise<string> {
  // Source and binary are staged per build: another averi process rewriting a shared source mid-compile breaks this
  // one's, and a pid is reused across containers sharing a temp dir.
  const staging = `${binary}.${process.pid}.${randomUUID()}`;
  const source = `${staging}.swift`;
  try {
    // Outside the compile's catch: a source that could not be written says nothing about the compiler.
    await writeFile(source, RECOGNIZER_SWIFT);
    try {
      await exec('swiftc', ['-O', '-o', staging, source], { timeoutMs: COMPILE_TIMEOUT_MS });
      await rename(staging, binary);
    } catch (e) {
      await rm(staging, { force: true }).catch(() => {});
      throw new OcrUnavailableError(`the OCR recognizer did not compile (swiftc -O): ${errorMessage(e)}`);
    }
  } finally {
    await rm(source, { force: true }).catch(() => {});
  }
  return binary;
}

export class VisionOcr implements OcrEngine {
  private binaryPromise: Promise<string> | undefined;

  constructor(private readonly exec: ExecFn = defaultExec) {}

  async recognize(png: Buffer, regions: OcrRegion[]): Promise<OcrRegionResult[]> {
    const unavailable = ocrUnavailableReason();
    if (unavailable !== undefined) throw new OcrUnavailableError(unavailable);
    if (regions.length === 0) return [];

    const binary = await this.binary();
    const dir = await mkdtemp(join(tmpdir(), 'averi-ocr-'));
    const pngPath = join(dir, 'shot.png');
    try {
      await writeFile(pngPath, png);
      const request = JSON.stringify({
        png: pngPath,
        regions: regions.map((r) => ({
          id: r.id,
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.w),
          h: Math.round(r.h),
        })),
      });
      const { stdout } = await this.exec(binary, [], {
        stdin: request,
        timeoutMs: RECOGNIZE_TIMEOUT_MS,
      });
      const parsed = JSON.parse(stdout.toString('utf8')) as { results: OcrRegionResult[] };
      return parsed.results.map((r) => ({
        ...r,
        lines: (r.lines ?? []).filter((l) => l.confidence >= MIN_OCR_CONFIDENCE),
      }));
    } finally {
      // A failed cleanup must not replace the read's answer.
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private binary(): Promise<string> {
    this.binaryPromise ??= this.buildBinary().catch((e: unknown) => {
      if (!(e instanceof OcrUnavailableError)) this.binaryPromise = undefined;
      throw e;
    });
    return this.binaryPromise;
  }

  private async buildBinary(): Promise<string> {
    const toolchain = await swiftToolchain(this.exec);
    const key = createHash('sha256').update(RECOGNIZER_SWIFT).update(toolchain).digest('hex').slice(0, 16);
    const dir = join(tmpdir(), 'averi-ocr-bin');
    const binary = join(dir, `recognizer-${key}`);
    await ownFolder(dir);
    if (isOwnFile(binary)) return binary;

    let build = compilesInFlight.get(binary);
    if (build === undefined) {
      build = compileRecognizer(this.exec, binary).finally(() => compilesInFlight.delete(binary));
      compilesInFlight.set(binary, build);
    }
    return build;
  }
}
