// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) 2026 Andrew Parker

import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { crc32, inflateRawSync, constants as zlibConstants } from "node:zlib";

export const EOCD_SIGNATURE = 0x06054b50; // PK\x05\x06
export const ZIP64_LOCATOR_SIGNATURE = 0x07064b50; // PK\x06\x07
export const ZIP64_EOCD_SIGNATURE = 0x06064b50; // PK\x06\x06
export const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50; // PK\x01\x02
export const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50; // PK\x03\x04

/**
 * Maximum trailing window read once to locate EOCD, optional ZIP64 locator,
 * and (in typical archives) the entire Central Directory in a single request:
 * 65,536 (max uint16 ZIP comment) + 22 (EOCD) + 20 (ZIP64 EOCD locator) = 65,578 bytes.
 */
export const MAX_EOCD_TAIL_BYTES = 65_536 + 22 + 20;

const ZIP64_EXTRA_HEADER_ID = 0x0001;
const UINT32_ZIP64_SENTINEL = 0xffffffff;
const UINT16_ZIP64_SENTINEL = 0xffff;
const LFH_SLACK_BYTES = 128;

/**
 * Raised when a remote server or proxy does not honor HTTP `Range` (`206 Partial Content`).
 */
export class RangeNotSupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RangeNotSupportedError";
  }
}

/**
 * Raised when ZIP structure, uncompressed byte length, CRC32, or SHA-512 verification fails.
 */
export class TemplateIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateIntegrityError";
  }
}

export interface ZipCentralDirectoryEntry {
  name: string;
  flags: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface RandomAccessByteSource {
  readonly totalSize: number;
  readRange(start: number, endInclusive: number): Promise<Buffer>;
}

export interface LocatedCentralDirectory {
  offset: number;
  size: number;
  buffer: Buffer;
  reusedTailBuffer: boolean;
  isZip64: boolean;
}

export interface SelectedZipTarget {
  entry: ZipCentralDirectoryEntry;
  outputFileName: string;
}

export interface ExtractTargetsOptions {
  destDir: string;
  force?: boolean;
  concurrency?: number;
}

export interface ExtractedTargetsSummary {
  extractedFiles: string[];
  skippedFiles: string[];
  reusedTailBufferForCentralDirectory: boolean;
  isZip64: boolean;
}

function readSafeUint64LE(buf: Buffer, offset: number, label: string): number {
  if (offset < 0 || offset + 8 > buf.length) {
    throw new TemplateIntegrityError(`Truncated 64-bit field while reading ${label}.`);
  }
  const value = buf.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new TemplateIntegrityError(
      `${label} (${value.toString()}) exceeds Number.MAX_SAFE_INTEGER.`,
    );
  }
  return Number(value);
}

/**
 * Creates a `RandomAccessByteSource` backed by an open local `FileHandle`.
 */
export function createFileByteSource(
  handle: FileHandle,
  totalSize: number,
): RandomAccessByteSource {
  return {
    totalSize,
    async readRange(start: number, endInclusive: number): Promise<Buffer> {
      if (start < 0 || endInclusive < start || endInclusive >= totalSize) {
        throw new RangeError(
          `Invalid file byte range ${start}-${endInclusive} for totalSize=${totalSize}.`,
        );
      }
      const length = endInclusive - start + 1;
      const out = Buffer.allocUnsafe(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(out, filled, length - filled, start + filled);
        if (bytesRead === 0) {
          throw new TemplateIntegrityError(
            `Unexpected EOF reading bytes ${start}-${endInclusive} (got ${filled} of ${length}).`,
          );
        }
        filled += bytesRead;
      }
      return out;
    },
  };
}

/**
 * Fetches the trailing `65,578` bytes once, scans backwards validating EOCD comment length
 * (and ZIP64 EOCD locator + record when present), and slices the Central Directory directly
 * out of that tail buffer whenever `cdOffset >= tailStart`.
 */
export async function locateAndReadCentralDirectory(
  source: RandomAccessByteSource,
): Promise<LocatedCentralDirectory> {
  const { totalSize } = source;
  if (!Number.isSafeInteger(totalSize) || totalSize < 22) {
    throw new TemplateIntegrityError(
      `Archive is too small to be a valid ZIP archive (${totalSize} bytes).`,
    );
  }

  const tailLength = Math.min(MAX_EOCD_TAIL_BYTES, totalSize);
  const tailStart = totalSize - tailLength;
  const tail = await source.readRange(tailStart, totalSize - 1);

  let eocdPos = -1;
  for (let pos = tail.length - 22; pos >= 0; pos--) {
    if (tail.readUInt32LE(pos) === EOCD_SIGNATURE) {
      const commentLength = tail.readUInt16LE(pos + 20);
      if (pos + 22 + commentLength === tail.length) {
        eocdPos = pos;
        break;
      }
    }
  }

  if (eocdPos === -1) {
    throw new TemplateIntegrityError("ZIP End of Central Directory (EOCD) record not found.");
  }

  const diskNumber = tail.readUInt16LE(eocdPos + 4);
  const cdDiskNumber = tail.readUInt16LE(eocdPos + 6);
  const entriesOnDisk = tail.readUInt16LE(eocdPos + 8);
  const entriesTotal = tail.readUInt16LE(eocdPos + 10);
  let cdSize = tail.readUInt32LE(eocdPos + 12);
  let cdOffset = tail.readUInt32LE(eocdPos + 16);

  if (
    (diskNumber !== 0 && diskNumber !== UINT16_ZIP64_SENTINEL) ||
    (cdDiskNumber !== 0 && cdDiskNumber !== UINT16_ZIP64_SENTINEL)
  ) {
    throw new TemplateIntegrityError("Multi-disk ZIP archives are not supported.");
  }

  const hasZip64Sentinel =
    cdSize === UINT32_ZIP64_SENTINEL ||
    cdOffset === UINT32_ZIP64_SENTINEL ||
    entriesTotal === UINT16_ZIP64_SENTINEL ||
    entriesOnDisk === UINT16_ZIP64_SENTINEL ||
    diskNumber === UINT16_ZIP64_SENTINEL ||
    cdDiskNumber === UINT16_ZIP64_SENTINEL;

  const hasAdjacentZip64Locator =
    eocdPos >= 20 && tail.readUInt32LE(eocdPos - 20) === ZIP64_LOCATOR_SIGNATURE;

  let isZip64 = false;
  if (hasZip64Sentinel || hasAdjacentZip64Locator) {
    const absLocatorOffset = tailStart + eocdPos - 20;
    if (absLocatorOffset < 0) {
      throw new TemplateIntegrityError("Missing ZIP64 End of Central Directory locator.");
    }

    const locatorBuf =
      eocdPos >= 20
        ? tail.subarray(eocdPos - 20, eocdPos)
        : await source.readRange(absLocatorOffset, absLocatorOffset + 19);

    if (locatorBuf.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
      if (hasZip64Sentinel) {
        throw new TemplateIntegrityError(
          "Missing or invalid ZIP64 End of Central Directory locator signature.",
        );
      }
    } else {
      isZip64 = true;
      const z64DiskNumber = locatorBuf.readUInt32LE(4);
      const z64EocdOffset = readSafeUint64LE(locatorBuf, 8, "ZIP64 EOCD offset");
      const totalDisks = locatorBuf.readUInt32LE(16);

      if (z64DiskNumber !== 0 || (totalDisks !== 0 && totalDisks !== 1)) {
        throw new TemplateIntegrityError("Multi-disk ZIP64 archives are not supported.");
      }
      if (z64EocdOffset < 0 || z64EocdOffset + 56 > totalSize) {
        throw new TemplateIntegrityError(
          `ZIP64 EOCD offset out of bounds (offset=${z64EocdOffset}, total=${totalSize}).`,
        );
      }

      const z64Buf =
        z64EocdOffset >= tailStart && z64EocdOffset + 56 <= totalSize
          ? tail.subarray(z64EocdOffset - tailStart, z64EocdOffset - tailStart + 56)
          : await source.readRange(z64EocdOffset, z64EocdOffset + 55);

      if (z64Buf.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
        throw new TemplateIntegrityError("Invalid ZIP64 End of Central Directory signature.");
      }

      const z64RemainingSize = readSafeUint64LE(z64Buf, 4, "ZIP64 EOCD size");
      if (z64RemainingSize < 44) {
        throw new TemplateIntegrityError(
          `Invalid ZIP64 End of Central Directory record size (${z64RemainingSize}).`,
        );
      }

      const z64ThisDisk = z64Buf.readUInt32LE(16);
      const z64CdDisk = z64Buf.readUInt32LE(20);
      if (z64ThisDisk !== 0 || z64CdDisk !== 0) {
        throw new TemplateIntegrityError("Multi-disk ZIP64 archives are not supported.");
      }

      cdSize = readSafeUint64LE(z64Buf, 40, "ZIP64 Central Directory size");
      cdOffset = readSafeUint64LE(z64Buf, 48, "ZIP64 Central Directory offset");
    }
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > totalSize) {
    throw new TemplateIntegrityError(
      `Central Directory out of bounds (offset=${cdOffset}, size=${cdSize}, total=${totalSize}).`,
    );
  }

  if (cdSize === 0) {
    return {
      offset: cdOffset,
      size: 0,
      buffer: Buffer.alloc(0),
      reusedTailBuffer: true,
      isZip64,
    };
  }

  if (cdOffset >= tailStart) {
    const relStart = cdOffset - tailStart;
    return {
      offset: cdOffset,
      size: cdSize,
      buffer: tail.subarray(relStart, relStart + cdSize),
      reusedTailBuffer: true,
      isZip64,
    };
  }

  const cdBuffer = await source.readRange(cdOffset, cdOffset + cdSize - 1);
  return {
    offset: cdOffset,
    size: cdSize,
    buffer: cdBuffer,
    reusedTailBuffer: false,
    isZip64,
  };
}

function parseZip64ExtraField(
  extra: Buffer,
  uncompressedSize: number,
  compressedSize: number,
  localHeaderOffset: number,
  diskNumberStart: number,
): {
  uncompressedSize: number;
  compressedSize: number;
  localHeaderOffset: number;
  diskNumberStart: number;
} {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(pos);
    const dataSize = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extra.length) {
      throw new TemplateIntegrityError("Truncated extra field in Central Directory entry.");
    }
    const field = extra.subarray(pos, pos + dataSize);
    pos += dataSize;

    if (headerId === ZIP64_EXTRA_HEADER_ID) {
      let idx = 0;
      let resolvedUncomp = uncompressedSize;
      let resolvedComp = compressedSize;
      let resolvedOffset = localHeaderOffset;
      let resolvedDisk = diskNumberStart;

      if (resolvedUncomp === UINT32_ZIP64_SENTINEL) {
        resolvedUncomp = readSafeUint64LE(field, idx, "ZIP64 uncompressed size");
        idx += 8;
      }
      if (resolvedComp === UINT32_ZIP64_SENTINEL) {
        resolvedComp = readSafeUint64LE(field, idx, "ZIP64 compressed size");
        idx += 8;
      }
      if (resolvedOffset === UINT32_ZIP64_SENTINEL) {
        resolvedOffset = readSafeUint64LE(field, idx, "ZIP64 local header offset");
        idx += 8;
      }
      if (resolvedDisk === UINT16_ZIP64_SENTINEL) {
        if (idx + 4 > field.length) {
          throw new TemplateIntegrityError("Truncated ZIP64 disk start field.");
        }
        resolvedDisk = field.readUInt32LE(idx);
      }

      return {
        uncompressedSize: resolvedUncomp,
        compressedSize: resolvedComp,
        localHeaderOffset: resolvedOffset,
        diskNumberStart: resolvedDisk,
      };
    }
  }

  throw new TemplateIntegrityError(
    "Central Directory entry contains ZIP64 sentinel values without a 0x0001 ZIP64 extra field.",
  );
}

/**
 * Parses all entries from a ZIP / ZIP64 Central Directory buffer.
 */
export function parseCentralDirectory(cd: Buffer): Map<string, ZipCentralDirectoryEntry> {
  const entries = new Map<string, ZipCentralDirectoryEntry>();
  let pos = 0;

  while (pos < cd.length) {
    if (pos + 46 > cd.length) {
      throw new TemplateIntegrityError(
        `Truncated Central Directory entry header at offset ${pos}.`,
      );
    }
    if (cd.readUInt32LE(pos) !== CENTRAL_DIRECTORY_SIGNATURE) {
      throw new TemplateIntegrityError(
        `Invalid Central Directory entry signature at offset ${pos}.`,
      );
    }

    const flags = cd.readUInt16LE(pos + 8);
    const compressionMethod = cd.readUInt16LE(pos + 10);
    const entryCrc32 = cd.readUInt32LE(pos + 16);
    let compressedSize = cd.readUInt32LE(pos + 20);
    let uncompressedSize = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    let diskNumberStart = cd.readUInt16LE(pos + 34);
    let localHeaderOffset = cd.readUInt32LE(pos + 42);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > cd.length) {
      throw new TemplateIntegrityError(
        `Truncated Central Directory variable fields at offset ${pos}.`,
      );
    }

    const name = cd.subarray(nameStart, extraStart).toString("utf8");
    const extra = cd.subarray(extraStart, extraStart + extraLen);

    if (
      uncompressedSize === UINT32_ZIP64_SENTINEL ||
      compressedSize === UINT32_ZIP64_SENTINEL ||
      localHeaderOffset === UINT32_ZIP64_SENTINEL ||
      diskNumberStart === UINT16_ZIP64_SENTINEL
    ) {
      const resolved = parseZip64ExtraField(
        extra,
        uncompressedSize,
        compressedSize,
        localHeaderOffset,
        diskNumberStart,
      );
      uncompressedSize = resolved.uncompressedSize;
      compressedSize = resolved.compressedSize;
      localHeaderOffset = resolved.localHeaderOffset;
      diskNumberStart = resolved.diskNumberStart;
    }

    if (diskNumberStart !== 0) {
      throw new TemplateIntegrityError(
        `Multi-disk entry "${name}" (disk ${diskNumberStart}) is not supported.`,
      );
    }

    entries.set(name, {
      name,
      flags,
      compressionMethod,
      crc32: entryCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    pos = nextPos;
  }

  return entries;
}

function assertSafeOutputFileName(outputFileName: string): void {
  if (
    !outputFileName ||
    outputFileName.includes("/") ||
    outputFileName.includes("\\") ||
    outputFileName.includes("\0") ||
    outputFileName === "." ||
    outputFileName === ".." ||
    basename(outputFileName) !== outputFileName
  ) {
    throw new TemplateIntegrityError(
      `Unsafe template entry filename rejected: ${JSON.stringify(outputFileName)}.`,
    );
  }
}

/**
 * Selects target Web template entries from a parsed Central Directory.
 * When `requestedEntries` is `"all"`, selects `templates/version.txt` and every `templates/web_*.zip`.
 */
export function selectWebTemplateTargets(
  entries: ReadonlyMap<string, ZipCentralDirectoryEntry>,
  requestedEntries: readonly string[] | "all",
): SelectedZipTarget[] {
  const targets: SelectedZipTarget[] = [];

  if (requestedEntries === "all") {
    const sortedNames = [...entries.keys()].sort();
    let hasVersionTxt = false;
    let webZipCount = 0;

    for (const name of sortedNames) {
      if (name === "templates/version.txt") {
        hasVersionTxt = true;
      } else if (name.startsWith("templates/web_") && name.endsWith(".zip")) {
        webZipCount += 1;
      } else {
        continue;
      }

      const outputFileName = name.slice("templates/".length);
      assertSafeOutputFileName(outputFileName);
      const entry = entries.get(name);
      if (entry) {
        targets.push({ entry, outputFileName });
      }
    }

    if (!hasVersionTxt || webZipCount === 0) {
      throw new TemplateIntegrityError(
        "Archive Central Directory is missing templates/version.txt or templates/web_*.zip entries.",
      );
    }
    return targets;
  }

  const missing: string[] = [];
  for (const rawName of requestedEntries) {
    const archivePath = rawName.startsWith("templates/") ? rawName : `templates/${rawName}`;
    const outputFileName = archivePath.slice("templates/".length);
    assertSafeOutputFileName(outputFileName);

    const entry = entries.get(archivePath);
    if (!entry) {
      missing.push(archivePath);
    } else {
      targets.push({ entry, outputFileName });
    }
  }

  if (missing.length > 0) {
    throw new TemplateIntegrityError(
      `Requested template entries not found in archive: ${missing.join(", ")}.`,
    );
  }

  return targets;
}

/**
 * Computes whether an existing file on disk already matches `expectedSize` and `expectedCrc32`.
 */
export async function fileMatchesSizeAndCrc32(
  filePath: string,
  expectedSize: number,
  expectedCrc32: number,
): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size !== expectedSize) {
      return false;
    }
  } catch {
    return false;
  }

  return new Promise<boolean>((resolveMatch) => {
    let runningCrc = 0;
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      runningCrc = crc32(buf, runningCrc) >>> 0;
    });
    stream.on("error", () => {
      resolveMatch(false);
    });
    stream.on("end", () => {
      resolveMatch(runningCrc >>> 0 === expectedCrc32 >>> 0);
    });
  });
}

function decompressAndVerifyEntry(
  compressedPayload: Buffer,
  entry: ZipCentralDirectoryEntry,
): Buffer {
  if ((entry.flags & 0x0001) !== 0) {
    throw new TemplateIntegrityError(`Encrypted ZIP entry "${entry.name}" is not supported.`);
  }

  let raw: Buffer;
  if (entry.compressionMethod === 0) {
    raw = compressedPayload;
  } else if (entry.compressionMethod === 8) {
    try {
      raw = inflateRawSync(compressedPayload, {
        finishFlush: zlibConstants.Z_FINISH,
        maxOutputLength: Math.max(entry.uncompressedSize + 1, 64),
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) {
        throw new TemplateIntegrityError(
          `${entry.name}: uncompressed size mismatch (exceeded expected ${entry.uncompressedSize} bytes).`,
        );
      }
      const msg = error instanceof Error ? error.message : String(error);
      throw new TemplateIntegrityError(`${entry.name}: invalid DEFLATE stream (${msg}).`);
    }
  } else {
    throw new TemplateIntegrityError(
      `${entry.name}: unsupported ZIP compression method ${entry.compressionMethod}.`,
    );
  }

  if (raw.length !== entry.uncompressedSize) {
    throw new TemplateIntegrityError(
      `${entry.name}: uncompressed size mismatch (got ${raw.length}, expected ${entry.uncompressedSize}).`,
    );
  }

  const actualCrc32 = crc32(raw) >>> 0;
  const expectedCrc32 = entry.crc32 >>> 0;
  if (actualCrc32 !== expectedCrc32) {
    throw new TemplateIntegrityError(
      `${entry.name}: CRC32 mismatch (got ${actualCrc32.toString(16).padStart(8, "0")}, expected ${expectedCrc32.toString(16).padStart(8, "0")}).`,
    );
  }

  return raw;
}

async function writeVerifiedFileAtomically(
  destDir: string,
  fileName: string,
  data: Buffer,
): Promise<void> {
  await mkdir(destDir, { recursive: true });
  const destPath = join(destDir, fileName);
  const tmpPath = join(
    destDir,
    `.${fileName}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );

  try {
    await writeFile(tmpPath, data);
    await rename(tmpPath, destPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function extractSingleTarget(
  source: RandomAccessByteSource,
  target: SelectedZipTarget,
  destDir: string,
  force: boolean,
): Promise<"extracted" | "skipped"> {
  const { entry, outputFileName } = target;
  const destPath = join(destDir, outputFileName);

  if (!force && (await fileMatchesSizeAndCrc32(destPath, entry.uncompressedSize, entry.crc32))) {
    return "skipped";
  }

  if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > source.totalSize) {
    throw new TemplateIntegrityError(
      `${entry.name}: Local File Header offset out of bounds (${entry.localHeaderOffset}).`,
    );
  }

  const estimatedHeaderBytes = 30 + Buffer.byteLength(entry.name, "utf8") + LFH_SLACK_BYTES;
  const initialEnd = Math.min(
    source.totalSize - 1,
    entry.localHeaderOffset + estimatedHeaderBytes + entry.compressedSize - 1,
  );

  let buf = await source.readRange(entry.localHeaderOffset, initialEnd);
  if (buf.length < 30 || buf.readUInt32LE(0) !== LOCAL_FILE_HEADER_SIGNATURE) {
    throw new TemplateIntegrityError(`${entry.name}: invalid Local File Header signature.`);
  }

  const lfhNameLen = buf.readUInt16LE(26);
  const lfhExtraLen = buf.readUInt16LE(28);
  const dataStart = 30 + lfhNameLen + lfhExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (entry.localHeaderOffset + dataEnd > source.totalSize) {
    throw new TemplateIntegrityError(`${entry.name}: compressed payload exceeds archive bounds.`);
  }

  if (dataEnd > buf.length) {
    const missingStart = entry.localHeaderOffset + buf.length;
    const missingEnd = entry.localHeaderOffset + dataEnd - 1;
    const extraChunk = await source.readRange(missingStart, missingEnd);
    buf = Buffer.concat([buf, extraChunk]);
  }

  const compressedPayload = buf.subarray(dataStart, dataEnd);
  const verifiedBytes = decompressAndVerifyEntry(compressedPayload, entry);
  await writeVerifiedFileAtomically(destDir, outputFileName, verifiedBytes);
  return "extracted";
}

/**
 * Extracts requested Godot Web template entries from a `RandomAccessByteSource`
 * with bounded concurrency, per-entry CRC32 & size verification, idempotent skipping,
 * and atomic temp-file replacement.
 */
export async function extractWebTemplatesFromSource(
  source: RandomAccessByteSource,
  requestedEntries: readonly string[] | "all",
  options: ExtractTargetsOptions,
): Promise<ExtractedTargetsSummary> {
  const cdInfo = await locateAndReadCentralDirectory(source);
  const entries = parseCentralDirectory(cdInfo.buffer);
  const targets = selectWebTemplateTargets(entries, requestedEntries);

  await mkdir(options.destDir, { recursive: true });

  const force = options.force ?? false;
  const workerCount = Math.max(1, Math.min(options.concurrency ?? 4, targets.length));
  const outcomes: Array<{ fileName: string; status: "extracted" | "skipped" }> = new Array(
    targets.length,
  );

  let nextIndex = 0;
  async function runWorker(): Promise<void> {
    while (nextIndex < targets.length) {
      const current = nextIndex;
      nextIndex += 1;
      const target = targets[current];
      if (!target) {
        continue;
      }
      const status = await extractSingleTarget(source, target, options.destDir, force);
      outcomes[current] = { fileName: target.outputFileName, status };
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const extractedFiles: string[] = [];
  const skippedFiles: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === "skipped") {
      skippedFiles.push(outcome.fileName);
    } else {
      extractedFiles.push(outcome.fileName);
    }
  }

  return {
    extractedFiles,
    skippedFiles,
    reusedTailBufferForCentralDirectory: cdInfo.reusedTailBuffer,
    isZip64: cdInfo.isZip64,
  };
}
