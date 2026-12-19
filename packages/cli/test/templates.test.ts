// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) 2026 Andrew Parker

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import {
  installGodotWebTemplates,
  normalizeGodotReleaseTag,
  normalizeGodotTemplateVersion,
  PINNED_GODOT_TPZ_SHA512,
  resolveGodotWebTemplatesDest,
  TemplateIntegrityError,
} from "../src/commands/templates.js";

interface MockArchiveEntryInput {
  name: string;
  content: Buffer | string;
  method?: 0 | 8;
  lfhExtraField?: Buffer;
  corruptCrc32?: boolean;
  corruptUncompressedSize?: number;
}

interface BuildMockZipOptions {
  zip64?: boolean;
  archiveComment?: Buffer;
}

function buildMockTpzArchive(
  inputs: readonly MockArchiveEntryInput[],
  options: BuildMockZipOptions = {},
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const item of inputs) {
    const raw = Buffer.isBuffer(item.content) ? item.content : Buffer.from(item.content, "utf8");
    const method = item.method ?? 8;
    const compressed = method === 0 ? raw : deflateRawSync(raw);
    const entryCrc = ((crc32(raw) >>> 0) ^ (item.corruptCrc32 ? 0xffffffff : 0)) >>> 0;
    const reportedUncompSize = item.corruptUncompressedSize ?? raw.length;
    const nameBuf = Buffer.from(item.name, "utf8");
    const lfhExtra = item.lfhExtraField ?? Buffer.alloc(0);

    // Local File Header (30 bytes + filename + LFH extra + payload)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(options.zip64 ? 45 : 20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(entryCrc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(reportedUncompSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(lfhExtra.length, 28);

    const entryOffset = offset;
    localParts.push(lfh, nameBuf, lfhExtra, compressed);
    offset += lfh.length + nameBuf.length + lfhExtra.length + compressed.length;

    // Central Directory Header (46 bytes + filename + optional ZIP64 extra)
    let cdExtra = Buffer.alloc(0);
    if (options.zip64) {
      cdExtra = Buffer.alloc(4 + 24);
      cdExtra.writeUInt16LE(0x0001, 0);
      cdExtra.writeUInt16LE(24, 2);
      cdExtra.writeBigUInt64LE(BigInt(reportedUncompSize), 4);
      cdExtra.writeBigUInt64LE(BigInt(compressed.length), 12);
      cdExtra.writeBigUInt64LE(BigInt(entryOffset), 20);
    }

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(options.zip64 ? 45 : 20, 4);
    cdh.writeUInt16LE(options.zip64 ? 45 : 20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(entryCrc, 16);
    cdh.writeUInt32LE(options.zip64 ? 0xffffffff : compressed.length, 20);
    cdh.writeUInt32LE(options.zip64 ? 0xffffffff : reportedUncompSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(cdExtra.length, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(options.zip64 ? 0xffffffff : entryOffset, 42);

    cdParts.push(cdh, nameBuf, cdExtra);
  }

  const cdOffset = offset;
  const cdBuffer = Buffer.concat(cdParts);
  const cdSize = cdBuffer.length;
  offset += cdSize;

  const tailParts: Buffer[] = [];
  if (options.zip64) {
    const z64EocdOffset = offset;
    const z64Eocd = Buffer.alloc(56);
    z64Eocd.writeUInt32LE(0x06064b50, 0);
    z64Eocd.writeBigUInt64LE(44n, 4);
    z64Eocd.writeUInt16LE(45, 12);
    z64Eocd.writeUInt16LE(45, 14);
    z64Eocd.writeUInt32LE(0, 16);
    z64Eocd.writeUInt32LE(0, 20);
    z64Eocd.writeBigUInt64LE(BigInt(inputs.length), 24);
    z64Eocd.writeBigUInt64LE(BigInt(inputs.length), 32);
    z64Eocd.writeBigUInt64LE(BigInt(cdSize), 40);
    z64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48);

    const z64Locator = Buffer.alloc(20);
    z64Locator.writeUInt32LE(0x07064b50, 0);
    z64Locator.writeUInt32LE(0, 4);
    z64Locator.writeBigUInt64LE(BigInt(z64EocdOffset), 8);
    z64Locator.writeUInt32LE(1, 16);

    tailParts.push(z64Eocd, z64Locator);
  }

  const comment = options.archiveComment ?? Buffer.alloc(0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(options.zip64 ? 0xffff : inputs.length, 8);
  eocd.writeUInt16LE(options.zip64 ? 0xffff : inputs.length, 10);
  eocd.writeUInt32LE(options.zip64 ? 0xffffffff : cdSize, 12);
  eocd.writeUInt32LE(options.zip64 ? 0xffffffff : cdOffset, 16);
  eocd.writeUInt16LE(comment.length, 20);

  tailParts.push(eocd, comment);
  return Buffer.concat([...localParts, cdBuffer, ...tailParts]);
}

function createStandardTemplateEntries(): MockArchiveEntryInput[] {
  // Include an ~80 KiB desktop entry at the front so total archive size exceeds the
  // 65,578-byte EOCD tail window (`tailStart > 0`) while `cdOffset >= tailStart`.
  const desktopPayload = Buffer.alloc(80 * 1024);
  for (let i = 0; i < desktopPayload.length; i++) {
    desktopPayload[i] = (i * 31 + 17) & 0xff;
  }

  return [
    { name: "templates/linux_release.x86_64", content: desktopPayload, method: 0 },
    { name: "templates/version.txt", content: "4.8.stable\n", method: 0 },
    {
      name: "templates/web_nothreads_release.zip",
      content: "payload:web_nothreads_release:v4.8",
      method: 8,
    },
    {
      name: "templates/web_nothreads_debug.zip",
      content: "payload:web_nothreads_debug:v4.8",
      method: 8,
      // Exercise LFH extra field > 128 bytes requiring the secondary slice fetch
      lfhExtraField: Buffer.alloc(200, 0xab),
    },
    { name: "templates/web_release.zip", content: "payload:web_release:v4.8", method: 8 },
    { name: "templates/web_debug.zip", content: "payload:web_debug:v4.8", method: 8 },
    {
      name: "templates/web_dlink_nothreads_release.zip",
      content: "payload:web_dlink_nothreads_release:v4.8",
      method: 8,
    },
    {
      name: "templates/web_dlink_nothreads_debug.zip",
      content: "payload:web_dlink_nothreads_debug:v4.8",
      method: 8,
    },
    {
      name: "templates/web_dlink_release.zip",
      content: "payload:web_dlink_release:v4.8",
      method: 8,
    },
    {
      name: "templates/web_dlink_debug.zip",
      content: "payload:web_dlink_debug:v4.8",
      method: 8,
    },
  ];
}

interface RecordedRequest {
  method: string;
  url: string;
  range: string | undefined;
}

const tempDirs: string[] = [];
const activeServers: Server[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sceneshard-templates-test-"));
  tempDirs.push(dir);
  return dir;
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer(handler);
  activeServers.push(server);
  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${addr.port}`, server };
}

function serveRangeArchive(archive: Buffer, recorded: RecordedRequest[]) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "UNKNOWN";
    const url = req.url ?? "/";
    const range = typeof req.headers.range === "string" ? req.headers.range : undefined;
    recorded.push({ method, url, range });

    // Simulate presigned S3/CDN redirect URLs that reject HEAD with 403 SignatureDoesNotMatch
    if (method !== "GET") {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Presigned URL only permits GET");
      return;
    }

    if (url.startsWith("/releases/")) {
      res.writeHead(302, { Location: "/presigned/templates.tpz?sig=get-only" });
      res.end();
      return;
    }

    if (!range) {
      res.writeHead(200, {
        "Content-Length": String(archive.length),
        "Content-Type": "application/octet-stream",
      });
      res.end(archive);
      return;
    }

    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!match?.[1] || !match[2]) {
      res.writeHead(416);
      res.end();
      return;
    }

    const start = Number(match[1]);
    const end = Math.min(archive.length - 1, Number(match[2]));
    if (start < 0 || start >= archive.length || end < start) {
      res.writeHead(416, { "Content-Range": `bytes */${archive.length}` });
      res.end();
      return;
    }

    const slice = archive.subarray(start, end + 1);
    res.writeHead(206, {
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${archive.length}`,
      "Content-Length": String(slice.length),
      "Content-Type": "application/octet-stream",
    });
    res.end(slice);
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Godot version & OS destination resolution", () => {
  it("normalizes release tags and resolves standard OS export_templates paths", () => {
    expect(normalizeGodotReleaseTag("4.8-stable")).toBe("4.8-stable");
    expect(normalizeGodotReleaseTag("v4.4.1-stable")).toBe("4.4.1-stable");
    expect(normalizeGodotTemplateVersion("4.8-stable")).toBe("4.8.stable");
    expect(normalizeGodotTemplateVersion("v4.8-rc1")).toBe("4.8.rc1");
    expect(() => normalizeGodotReleaseTag("../evil")).toThrow(/Invalid Godot version tag/);

    expect(
      resolveGodotWebTemplatesDest({
        version: "4.8-stable",
        platform: "darwin",
        env: {},
        home: "/Users/alice",
      }),
    ).toBe("/Users/alice/Library/Application Support/Godot/export_templates/4.8.stable");

    expect(
      resolveGodotWebTemplatesDest({
        version: "4.8-stable",
        platform: "linux",
        env: {},
        home: "/home/alice",
      }),
    ).toBe("/home/alice/.local/share/godot/export_templates/4.8.stable");

    expect(
      resolveGodotWebTemplatesDest({
        version: "4.8-stable",
        platform: "linux",
        env: { XDG_DATA_HOME: "/custom/xdg" },
        home: "/home/alice",
      }),
    ).toBe("/custom/xdg/godot/export_templates/4.8.stable");

    expect(
      resolveGodotWebTemplatesDest({
        version: "4.8-stable",
        platform: "linux",
        env: { SCENESHARD_GODOT_TEMPLATES_DIR: "/override/templates" },
        home: "/home/alice",
      }),
    ).toBe("/override/templates/4.8.stable");
  });
});

describe("sceneshard templates install (HTTP Range & fallback)", () => {
  it("extracts default nothreads templates via GET-only 206 Range requests and reuses tail buffer for Central Directory", async () => {
    // Embed a fake EOCD signature inside the ZIP comment to exercise backwards comment-length validation
    const trickyComment = Buffer.concat([
      Buffer.from("prefix-", "utf8"),
      Buffer.from([0x50, 0x4b, 0x05, 0x06]),
      Buffer.from("-trailing-comment", "utf8"),
    ]);
    const archive = buildMockTpzArchive(createStandardTemplateEntries(), {
      archiveComment: trickyComment,
    });
    expect(archive.length).toBeGreaterThan(65_578);

    const recorded: RecordedRequest[] = [];
    const { baseUrl } = await startMockServer(serveRangeArchive(archive, recorded));
    const destDir = makeTempDir();

    const result = await installGodotWebTemplates({
      url: `${baseUrl}/releases/Godot_v4.8-stable_export_templates.tpz`,
      destDir,
    });

    expect(result.mode).toBe("range");
    expect(result.variant).toBe("nothreads");
    expect(result.reusedTailBufferForCentralDirectory).toBe(true);
    expect(result.isZip64).toBe(false);
    expect(result.extractedFiles).toEqual([
      "version.txt",
      "web_nothreads_release.zip",
      "web_nothreads_debug.zip",
    ]);
    expect(result.skippedFiles).toEqual([]);
    // Downloaded bytes should be tiny compared to the 80+ KiB desktop archive
    expect(result.downloadedBytes).toBeLessThan(archive.length);

    expect(readFileSync(join(destDir, "version.txt"), "utf8")).toBe("4.8.stable\n");
    expect(readFileSync(join(destDir, "web_nothreads_release.zip"), "utf8")).toBe(
      "payload:web_nothreads_release:v4.8",
    );
    expect(readFileSync(join(destDir, "web_nothreads_debug.zip"), "utf8")).toBe(
      "payload:web_nothreads_debug:v4.8",
    );
    expect(existsSync(join(destDir, "web_release.zip"))).toBe(false);
    expect(existsSync(join(destDir, "linux_release.x86_64"))).toBe(false);

    // Every single request must be GET (never HEAD)
    expect(recorded.every((r) => r.method === "GET")).toBe(true);

    // Verify presigned redirect URL was reused directly after the initial 1-byte probe:
    // 1) /releases/... (bytes=0-0 -> 302)
    // 2) /presigned/... (bytes=0-0 -> 206)
    // 3) /presigned/... (trailing 65,578-byte tail containing EOCD + Central Directory)
    // 4..7) entry ranges (with web_nothreads_debug.zip taking 2 slices due to 200-byte LFH extra)
    const presignedRanges = recorded
      .filter((r) => r.url.startsWith("/presigned/"))
      .map((r) => r.range);
    expect(presignedRanges[0]).toBe("bytes=0-0");
    const expectedTailStart = archive.length - 65_578;
    expect(presignedRanges[1]).toBe(`bytes=${expectedTailStart}-${archive.length - 1}`);
    // Confirm there was NO redundant standalone Central Directory Range request before entries
    expect(presignedRanges.length).toBe(6);
  });

  it("supports threads, dlink, and all variants plus ZIP64 archives", async () => {
    const zip64Archive = buildMockTpzArchive(createStandardTemplateEntries(), { zip64: true });
    const recorded: RecordedRequest[] = [];
    const { baseUrl } = await startMockServer(serveRangeArchive(zip64Archive, recorded));

    const threadsDir = makeTempDir();
    const threadsResult = await installGodotWebTemplates({
      url: `${baseUrl}/presigned/templates.tpz`,
      destDir: threadsDir,
      variant: "threads",
    });
    expect(threadsResult.isZip64).toBe(true);
    expect(threadsResult.reusedTailBufferForCentralDirectory).toBe(true);
    expect(threadsResult.extractedFiles).toEqual([
      "version.txt",
      "web_nothreads_release.zip",
      "web_nothreads_debug.zip",
      "web_release.zip",
      "web_debug.zip",
    ]);

    const dlinkDir = makeTempDir();
    const dlinkResult = await installGodotWebTemplates({
      url: `${baseUrl}/presigned/templates.tpz`,
      destDir: dlinkDir,
      variant: "dlink",
    });
    expect(dlinkResult.extractedFiles).toEqual([
      "version.txt",
      "web_dlink_nothreads_release.zip",
      "web_dlink_nothreads_debug.zip",
      "web_dlink_release.zip",
      "web_dlink_debug.zip",
    ]);

    const allDir = makeTempDir();
    const allResult = await installGodotWebTemplates({
      url: `${baseUrl}/presigned/templates.tpz`,
      destDir: allDir,
      variant: "all",
    });
    expect(allResult.extractedFiles).toHaveLength(9); // version.txt + all 8 web_*.zip
  });

  it("skips already-matching CRC32 files idempotently and overwrites corrupted or --force targets", async () => {
    const archive = buildMockTpzArchive(createStandardTemplateEntries());
    const recorded: RecordedRequest[] = [];
    const { baseUrl } = await startMockServer(serveRangeArchive(archive, recorded));
    const destDir = makeTempDir();
    const url = `${baseUrl}/presigned/templates.tpz`;

    await installGodotWebTemplates({ url, destDir });
    recorded.length = 0;

    // Second run: all 3 files match size + CRC32 -> 0 entry downloads (only 0-0 probe + tail)
    const second = await installGodotWebTemplates({ url, destDir });
    expect(second.extractedFiles).toEqual([]);
    expect(second.skippedFiles).toEqual([
      "version.txt",
      "web_nothreads_release.zip",
      "web_nothreads_debug.zip",
    ]);
    expect(recorded).toHaveLength(2);

    // Corrupt a single byte in web_nothreads_release.zip (preserving file length!)
    const targetFile = join(destDir, "web_nothreads_release.zip");
    const corrupted = Buffer.from(readFileSync(targetFile));
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    writeFileSync(targetFile, corrupted);
    recorded.length = 0;

    // Third run without --force: detects CRC32 mismatch on disk and re-fetches ONLY that file
    const third = await installGodotWebTemplates({ url, destDir });
    expect(third.extractedFiles).toEqual(["web_nothreads_release.zip"]);
    expect(third.skippedFiles).toEqual(["version.txt", "web_nothreads_debug.zip"]);
    expect(readFileSync(targetFile, "utf8")).toBe("payload:web_nothreads_release:v4.8");

    // Fourth run with force: true re-extracts every target
    const fourth = await installGodotWebTemplates({ url, destDir, force: true });
    expect(fourth.extractedFiles).toEqual([
      "version.txt",
      "web_nothreads_release.zip",
      "web_nothreads_debug.zip",
    ]);
    expect(fourth.skippedFiles).toEqual([]);
  });

  it("aborts 200 non-Range probe stream immediately without buffering and falls back to streaming SHA-512 full download", async () => {
    // Build a ~512 KiB archive so slow chunked streaming on the 200 probe can verify early abort
    const entries = createStandardTemplateEntries();
    entries[0] = {
      name: "templates/linux_release.x86_64",
      content: Buffer.alloc(512 * 1024, 0x5a),
      method: 0,
    };
    const archive = buildMockTpzArchive(entries);
    const archiveSha512 = createHash("sha512").update(archive).digest("hex");

    let probeAbortedBeforeFinish = false;
    let probeBytesSent = 0;
    let fullDownloadRequests = 0;

    const { baseUrl } = await startMockServer((req, res) => {
      if (req.headers.range) {
        // Server ignores Range and starts streaming a 200 full payload slowly
        res.writeHead(200, {
          "Content-Length": String(archive.length),
          "Content-Type": "application/octet-stream",
        });
        res.flushHeaders();

        let offset = 0;
        const chunkSize = 16 * 1024;
        const timer = setInterval(() => {
          if (res.destroyed || offset >= archive.length) {
            clearInterval(timer);
            if (!res.destroyed) {
              res.end();
            }
            return;
          }
          const slice = archive.subarray(offset, Math.min(archive.length, offset + chunkSize));
          offset += slice.length;
          probeBytesSent += slice.length;
          res.write(slice);
        }, 15);

        res.on("close", () => {
          clearInterval(timer);
          if (!res.writableFinished) {
            probeAbortedBeforeFinish = true;
          }
        });
        return;
      }

      fullDownloadRequests += 1;
      res.writeHead(200, {
        "Content-Length": String(archive.length),
        "Content-Type": "application/octet-stream",
      });
      res.end(archive);
    });

    const destDir = makeTempDir();
    const result = await installGodotWebTemplates({
      url: `${baseUrl}/templates.tpz`,
      destDir,
      sha512: archiveSha512,
    });

    expect(probeAbortedBeforeFinish).toBe(true);
    expect(probeBytesSent).toBeLessThan(archive.length);
    expect(fullDownloadRequests).toBe(1);
    expect(result.mode).toBe("full");
    expect(result.archiveSize).toBe(archive.length);
    expect(result.extractedFiles).toEqual([
      "version.txt",
      "web_nothreads_release.zip",
      "web_nothreads_debug.zip",
    ]);
    expect(readFileSync(join(destDir, "web_nothreads_release.zip"), "utf8")).toBe(
      "payload:web_nothreads_release:v4.8",
    );
  });

  it("rejects CRC32, uncompressed size, and SHA-512 mismatches without leaving corrupt files on disk", async () => {
    // 1. CRC32 mismatch on Range path
    const badCrcEntries = createStandardTemplateEntries();
    badCrcEntries[2] = {
      name: "templates/web_nothreads_release.zip",
      content: "corrupted-crc-payload",
      corruptCrc32: true,
    };
    const badCrcArchive = buildMockTpzArchive(badCrcEntries);
    const { baseUrl: crcUrl } = await startMockServer(serveRangeArchive(badCrcArchive, []));
    const crcDest = makeTempDir();

    await expect(
      installGodotWebTemplates({
        url: `${crcUrl}/presigned/templates.tpz`,
        destDir: crcDest,
        concurrency: 1,
      }),
    ).rejects.toThrow(TemplateIntegrityError);
    expect(existsSync(join(crcDest, "web_nothreads_release.zip"))).toBe(false);
    expect(readdirSync(crcDest).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    // 2. Uncompressed size mismatch on Range path
    const badSizeEntries = createStandardTemplateEntries();
    badSizeEntries[2] = {
      name: "templates/web_nothreads_release.zip",
      content: "short",
      corruptUncompressedSize: 999,
    };
    const badSizeArchive = buildMockTpzArchive(badSizeEntries);
    const { baseUrl: sizeUrl } = await startMockServer(serveRangeArchive(badSizeArchive, []));
    const sizeDest = makeTempDir();

    await expect(
      installGodotWebTemplates({
        url: `${sizeUrl}/presigned/templates.tpz`,
        destDir: sizeDest,
        concurrency: 1,
      }),
    ).rejects.toThrow(/uncompressed size mismatch/);
    expect(existsSync(join(sizeDest, "web_nothreads_release.zip"))).toBe(false);

    // 3. SHA-512 mismatch on 200 full-download fallback (automatic 4.8-stable pinned SHA-512)
    const validArchive = buildMockTpzArchive(createStandardTemplateEntries());
    const { baseUrl: noRangeUrl } = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Length": String(validArchive.length) });
      res.end(validArchive);
    });
    const shaDest = makeTempDir();

    expect(PINNED_GODOT_TPZ_SHA512["4.8-stable"]).toHaveLength(128);
    await expect(
      installGodotWebTemplates({
        version: "4.8-stable",
        url: `${noRangeUrl}/templates.tpz`,
        destDir: shaDest,
      }),
    ).rejects.toThrow(/SHA-512 mismatch/);
    expect(readdirSync(shaDest)).toEqual([]);
  });

  it("wires `sceneshard templates install` through the CLI entrypoint", async () => {
    const archive = buildMockTpzArchive(createStandardTemplateEntries());
    const { baseUrl } = await startMockServer(serveRangeArchive(archive, []));
    const destDir = makeTempDir();

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await runCli(["templates", "--help"])).toBe(0);
      expect(await runCli(["templates", "install", "--help"])).toBe(0);
      expect(await runCli(["templates", "unknown"])).toBe(1);

      logSpy.mockClear();
      const code = await runCli([
        "templates",
        "install",
        "--version",
        "4.8-stable",
        "--variant",
        "nothreads",
        "--url",
        `${baseUrl}/presigned/templates.tpz`,
        "--dest",
        destDir,
        "--json",
      ]);
      expect(code).toBe(0);
      const parsed = JSON.parse(String(logSpy.mock.calls[0]?.[0] ?? "{}")) as {
        mode: string;
        extractedFiles: string[];
      };
      expect(parsed.mode).toBe("range");
      expect(parsed.extractedFiles).toEqual([
        "version.txt",
        "web_nothreads_release.zip",
        "web_nothreads_debug.zip",
      ]);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
