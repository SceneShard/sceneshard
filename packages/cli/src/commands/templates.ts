// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) 2026 Andrew Parker

import { createHash, randomBytes } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { getGodotExportTemplatesDirs } from "../toolchain/probe.js";
import {
  createFileByteSource,
  extractWebTemplatesFromSource,
  type RandomAccessByteSource,
  RangeNotSupportedError,
  TemplateIntegrityError,
} from "../toolchain/zip-range.js";
import { getCliVersion } from "../version.js";

export const DEFAULT_GODOT_TEMPLATE_VERSION = "4.8-stable";

export const PINNED_GODOT_TPZ_SHA512: Readonly<Record<string, string>> = {
  "4.8-stable":
    "1a9f118018565249d83751c9278940b08c1c00bf5c02951a55741a122cefed497fe7178832ec3818b3887f7adab03b0e4f07b0526080325292d2a08679f7e307",
};

export const WEB_TEMPLATE_VARIANTS = ["nothreads", "threads", "dlink", "all"] as const;

export type WebTemplateVariant = (typeof WEB_TEMPLATE_VARIANTS)[number];

const NOTHREADS_ENTRIES = [
  "version.txt",
  "web_nothreads_release.zip",
  "web_nothreads_debug.zip",
] as const;

const THREADS_ENTRIES = [...NOTHREADS_ENTRIES, "web_release.zip", "web_debug.zip"] as const;

const DLINK_ENTRIES = [
  "version.txt",
  "web_dlink_nothreads_release.zip",
  "web_dlink_nothreads_debug.zip",
  "web_dlink_release.zip",
  "web_dlink_debug.zip",
] as const;

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

export interface ResolveTemplatesDestOptions {
  version?: string;
  destDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

export interface InstallWebTemplatesOptions {
  /** Godot release tag (default: `"4.8-stable"`). */
  version?: string;
  /** Web template variant bundle (default: `"nothreads"`). */
  variant?: WebTemplateVariant;
  /** Explicit destination directory override (defaults to OS Godot `export_templates/<normalized-version>`). */
  destDir?: string;
  /** Override `.tpz` archive URL. */
  url?: string;
  /**
   * Expected 128-hex-character SHA-512 digest of the full `.tpz` archive for non-Range `200` fallback.
   * Automatically pinned for `"4.8-stable"` when omitted (`undefined`); pass `null` programmatically to skip.
   */
  sha512?: string | null;
  /** Overwrite existing template files even when byte size and CRC32 already match (default: `false`). */
  force?: boolean;
  /** Parallel entry downloads in HTTP `Range` mode (default: `4`). */
  concurrency?: number;
  /** Per-request HTTP timeout in milliseconds (default: `60_000`). */
  timeoutMs?: number;
  /** Maximum attempts per HTTP request for transient failures (default: `3`). */
  retries?: number;
  /** Retry backoff base delay in milliseconds (default: `500`). */
  retryDelayMs?: number;
  /** Injectable `fetch` implementation for testing (defaults to `globalThis.fetch`). */
  fetchImpl?: typeof fetch;
  /** Platform override for destination path resolution. */
  platform?: NodeJS.Platform;
  /** Environment override for destination path resolution. */
  env?: NodeJS.ProcessEnv;
  /** Home directory override for destination path resolution. */
  home?: string;
}

export interface InstallWebTemplatesResult {
  mode: "range" | "full";
  version: string;
  normalizedVersion: string;
  variant: WebTemplateVariant;
  destDir: string;
  sourceUrl: string;
  archiveSize: number;
  downloadedBytes: number;
  extractedFiles: string[];
  skippedFiles: string[];
  reusedTailBufferForCentralDirectory: boolean;
  isZip64: boolean;
  elapsedMs: number;
}

/**
 * Normalizes a Godot release tag (e.g. `"v4.8-stable"` -> `"4.8-stable"`).
 */
export function normalizeGodotReleaseTag(
  rawVersion: string = DEFAULT_GODOT_TEMPLATE_VERSION,
): string {
  const trimmed = rawVersion.trim().replace(/^v(?=\d)/i, "");
  if (!trimmed || !/^[0-9A-Za-z._-]+$/.test(trimmed)) {
    throw new Error(
      `Invalid Godot version tag ${JSON.stringify(rawVersion)}. Expected a tag such as "4.8-stable".`,
    );
  }
  return trimmed;
}

/**
 * Converts a Godot release tag into Godot's `export_templates/<version>` directory name
 * (e.g. `"4.8-stable"` -> `"4.8.stable"`, `"4.4.1-stable"` -> `"4.4.1.stable"`).
 */
export function normalizeGodotTemplateVersion(
  rawVersion: string = DEFAULT_GODOT_TEMPLATE_VERSION,
): string {
  return normalizeGodotReleaseTag(rawVersion).replace(/-/g, ".");
}

/**
 * Parses and validates a `--variant` option string.
 */
export function parseWebTemplateVariant(raw: string): WebTemplateVariant {
  if ((WEB_TEMPLATE_VARIANTS as readonly string[]).includes(raw)) {
    return raw as WebTemplateVariant;
  }
  throw new Error(
    `Invalid --variant "${raw}". Expected one of: ${WEB_TEMPLATE_VARIANTS.join(", ")}.`,
  );
}

/**
 * Maps a `WebTemplateVariant` to the exact filenames under `templates/` inside `.tpz`
 * (or `"all"` for `templates/version.txt` + every `templates/web_*.zip`).
 */
export function resolveVariantTemplateEntries(
  variant: WebTemplateVariant,
): readonly string[] | "all" {
  switch (variant) {
    case "nothreads":
      return NOTHREADS_ENTRIES;
    case "threads":
      return THREADS_ENTRIES;
    case "dlink":
      return DLINK_ENTRIES;
    case "all":
      return "all";
  }
}

/**
 * Resolves the destination directory where Godot expects export templates for `version`.
 */
export function resolveGodotWebTemplatesDest(options: ResolveTemplatesDestOptions = {}): string {
  if (options.destDir) {
    return resolve(options.destDir);
  }
  const normalizedVersion = normalizeGodotTemplateVersion(
    options.version ?? DEFAULT_GODOT_TEMPLATE_VERSION,
  );
  const candidateRoots = getGodotExportTemplatesDirs(
    options.platform ?? process.platform,
    options.env ?? process.env,
    options.home ?? homedir(),
  );
  const rootDir =
    candidateRoots[0] ?? join(homedir(), ".local", "share", "godot", "export_templates");
  return resolve(join(rootDir, normalizedVersion));
}

function normalizeSha512Option(
  rawSha512: string | null | undefined,
  releaseTag: string,
): string | null {
  if (rawSha512 === null) {
    return null;
  }
  if (rawSha512 === undefined) {
    return PINNED_GODOT_TPZ_SHA512[releaseTag] ?? null;
  }
  const cleaned = rawSha512.trim().toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(cleaned)) {
    throw new Error(
      `Invalid --sha512 value "${rawSha512}". Expected a 128-character hexadecimal SHA-512 digest.`,
    );
  }
  return cleaned;
}

function buildDefaultReleaseUrls(releaseTag: string): [string, string] {
  const asset = `Godot_v${releaseTag}_export_templates.tpz`;
  return [
    `https://github.com/godotengine/godot/releases/download/${releaseTag}/${asset}`,
    `https://github.com/godotengine/godot-builds/releases/download/${releaseTag}/${asset}`,
  ];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
}

function abortResponseStream(controller: AbortController, response: Response): void {
  controller.abort();
  if (response.body && !response.body.locked) {
    void response.body.cancel().catch(() => {});
  }
}

async function readBoundedResponseBytes(
  response: Response,
  expectedLength: number,
  controller: AbortController,
  contextLabel: string,
): Promise<Buffer> {
  if (!response.body) {
    if (expectedLength === 0) {
      return Buffer.alloc(0);
    }
    throw new TemplateIntegrityError(`Empty HTTP response body for ${contextLabel}.`);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  const nodeStream = Readable.fromWeb(response.body as unknown as NodeWebReadableStream);

  for await (const chunk of nodeStream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > expectedLength) {
      controller.abort();
      throw new TemplateIntegrityError(
        `${contextLabel} returned more than expected ${expectedLength} bytes.`,
      );
    }
    chunks.push(buf);
  }

  if (total !== expectedLength) {
    throw new TemplateIntegrityError(
      `${contextLabel} returned ${total} bytes (expected ${expectedLength}).`,
    );
  }

  return chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks, total);
}

interface HttpRequestContext {
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs: number;
  retries: number;
  retryDelayMs: number;
}

async function withHttpRetries<T>(
  ctx: HttpRequestContext,
  operation: (attempt: number) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < ctx.retries; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      if (
        error instanceof RangeNotSupportedError ||
        error instanceof TemplateIntegrityError ||
        (error instanceof HttpStatusError && !RETRYABLE_HTTP_STATUSES.has(error.status))
      ) {
        throw error;
      }
      lastError = error;
      if (attempt + 1 < ctx.retries) {
        await sleep(ctx.retryDelayMs * (attempt + 1));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

interface RangeProbeResult {
  finalUrl: string;
  totalSize: number;
  downloadedBytes: number;
}

/**
 * Probes HTTP `Range` support with a single 1-byte `GET` (`Range: bytes=0-0`) request rather
 * than `HEAD` so CDN/S3 presigned redirect URLs signed for `GET` succeed in one round-trip.
 * If the server ignores `Range` and responds `200`, aborts the response stream immediately.
 */
async function probeUrlWithSingleByteGet(
  url: string,
  ctx: HttpRequestContext,
): Promise<RangeProbeResult> {
  return withHttpRetries(ctx, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);

    try {
      const response = await ctx.fetchImpl(url, {
        method: "GET",
        headers: {
          Range: "bytes=0-0",
          "User-Agent": ctx.userAgent,
        },
        redirect: "follow",
        signal: controller.signal,
      });

      if (response.status === 200) {
        abortResponseStream(controller, response);
        throw new RangeNotSupportedError(
          "Server ignored HTTP Range header and responded with 200 OK.",
        );
      }

      if (response.status !== 206) {
        abortResponseStream(controller, response);
        if (response.status >= 400) {
          throw new HttpStatusError(
            response.status,
            `HTTP ${response.status} ${response.statusText} while probing ${url}.`,
          );
        }
        throw new RangeNotSupportedError(
          `Expected HTTP 206 Partial Content for Range probe, received HTTP ${response.status}.`,
        );
      }

      const contentRange = response.headers.get("content-range") ?? "";
      const match = /^bytes\s+0-0\/(\d+)$/i.exec(contentRange.trim());
      if (!match?.[1]) {
        abortResponseStream(controller, response);
        throw new RangeNotSupportedError(
          `Missing or unsupported Content-Range header on 206 probe: ${JSON.stringify(contentRange)}.`,
        );
      }

      const totalSize = Number(match[1]);
      if (!Number.isSafeInteger(totalSize) || totalSize < 22) {
        abortResponseStream(controller, response);
        throw new RangeNotSupportedError(
          `Invalid archive total size in Content-Range: ${JSON.stringify(contentRange)}.`,
        );
      }

      const probeBody = await readBoundedResponseBytes(
        response,
        1,
        controller,
        "Range bytes=0-0 probe",
      );

      return {
        finalUrl: response.url || url,
        totalSize,
        downloadedBytes: probeBody.length,
      };
    } finally {
      clearTimeout(timer);
    }
  });
}

async function fetchHttpByteRange(
  url: string,
  start: number,
  endInclusive: number,
  ctx: HttpRequestContext,
): Promise<Buffer> {
  if (start < 0 || endInclusive < start) {
    throw new RangeError(`Invalid HTTP byte range ${start}-${endInclusive}.`);
  }
  const expectedLength = endInclusive - start + 1;
  const rangeHeader = `bytes=${start}-${endInclusive}`;

  return withHttpRetries(ctx, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);

    try {
      const response = await ctx.fetchImpl(url, {
        method: "GET",
        headers: {
          Range: rangeHeader,
          "User-Agent": ctx.userAgent,
        },
        redirect: "follow",
        signal: controller.signal,
      });

      if (response.status === 200) {
        abortResponseStream(controller, response);
        throw new RangeNotSupportedError(
          `Server ignored Range ${rangeHeader} and responded with 200 OK.`,
        );
      }

      if (response.status !== 206) {
        abortResponseStream(controller, response);
        if (response.status >= 400) {
          throw new HttpStatusError(
            response.status,
            `HTTP ${response.status} ${response.statusText} while fetching ${rangeHeader} from ${url}.`,
          );
        }
        throw new RangeNotSupportedError(
          `Expected HTTP 206 for ${rangeHeader}, received HTTP ${response.status}.`,
        );
      }

      return await readBoundedResponseBytes(response, expectedLength, controller, rangeHeader);
    } finally {
      clearTimeout(timer);
    }
  });
}

async function downloadAndExtractFullArchive(
  url: string,
  destDir: string,
  requestedEntries: readonly string[] | "all",
  expectedSha512: string | null,
  force: boolean,
  concurrency: number,
  ctx: HttpRequestContext,
): Promise<{
  archiveSize: number;
  downloadedBytes: number;
  extractedFiles: string[];
  skippedFiles: string[];
  reusedTailBufferForCentralDirectory: boolean;
  isZip64: boolean;
}> {
  const tmpTpzPath = join(
    tmpdir(),
    `.sceneshard-godot-templates-${process.pid}-${randomBytes(8).toString("hex")}.tpz`,
  );

  try {
    const downloadedBytes = await withHttpRetries(ctx, async () => {
      const controller = new AbortController();
      let timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
      const refreshTimeout = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
      };

      try {
        const response = await ctx.fetchImpl(url, {
          method: "GET",
          headers: {
            "User-Agent": ctx.userAgent,
          },
          redirect: "follow",
          signal: controller.signal,
        });

        if (!response.ok) {
          abortResponseStream(controller, response);
          throw new HttpStatusError(
            response.status,
            `HTTP ${response.status} ${response.statusText} while downloading ${url}.`,
          );
        }

        if (!response.body) {
          throw new TemplateIntegrityError(`Empty HTTP response body while downloading ${url}.`);
        }

        const writeHandle = await open(tmpTpzPath, "w");
        const hasher = expectedSha512 ? createHash("sha512") : null;
        let written = 0;

        try {
          const nodeStream = Readable.fromWeb(response.body as unknown as NodeWebReadableStream);
          for await (const chunk of nodeStream) {
            refreshTimeout();
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            await writeHandle.write(buf);
            written += buf.length;
            hasher?.update(buf);
          }
        } finally {
          await writeHandle.close();
        }

        if (hasher && expectedSha512) {
          const actualSha512 = hasher.digest("hex").toLowerCase();
          if (actualSha512 !== expectedSha512) {
            throw new TemplateIntegrityError(
              `Full .tpz SHA-512 mismatch (expected ${expectedSha512}, got ${actualSha512}).`,
            );
          }
        }

        return written;
      } finally {
        clearTimeout(timer);
      }
    });

    const readHandle = await open(tmpTpzPath, "r");
    try {
      const fileSource = createFileByteSource(readHandle, downloadedBytes);
      const summary = await extractWebTemplatesFromSource(fileSource, requestedEntries, {
        destDir,
        force,
        concurrency,
      });

      return {
        archiveSize: downloadedBytes,
        downloadedBytes,
        extractedFiles: summary.extractedFiles,
        skippedFiles: summary.skippedFiles,
        reusedTailBufferForCentralDirectory: summary.reusedTailBufferForCentralDirectory,
        isZip64: summary.isZip64,
      };
    } finally {
      await readHandle.close();
    }
  } finally {
    await rm(tmpTpzPath, { force: true }).catch(() => {});
  }
}

/**
 * Installs Web-only Godot export templates via HTTP `Range` ZIP Central Directory extraction,
 * falling back to a streaming SHA-512-verified full `.tpz` download if `Range` is ignored.
 */
export async function installGodotWebTemplates(
  options: InstallWebTemplatesOptions = {},
): Promise<InstallWebTemplatesResult> {
  const startTime = performance.now();
  const releaseTag = normalizeGodotReleaseTag(options.version ?? DEFAULT_GODOT_TEMPLATE_VERSION);
  const normalizedVersion = normalizeGodotTemplateVersion(releaseTag);
  const variant = options.variant ?? "nothreads";
  parseWebTemplateVariant(variant);

  const requestedEntries = resolveVariantTemplateEntries(variant);
  const destDir = resolveGodotWebTemplatesDest({
    version: releaseTag,
    ...(options.destDir ? { destDir: options.destDir } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.home ? { home: options.home } : {}),
  });

  const expectedSha512 = normalizeSha512Option(options.sha512, releaseTag);
  const force = options.force ?? false;
  const concurrency = Math.max(1, options.concurrency ?? 4);

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const ctx: HttpRequestContext = {
    fetchImpl,
    userAgent: `sceneshard-cli/${getCliVersion()}`,
    timeoutMs: options.timeoutMs ?? 60_000,
    retries: Math.max(1, options.retries ?? 3),
    retryDelayMs: options.retryDelayMs ?? 500,
  };

  const candidateUrls = options.url ? [options.url] : buildDefaultReleaseUrls(releaseTag);
  let selectedUrl = candidateUrls[0] ?? "";

  for (let i = 0; i < candidateUrls.length; i++) {
    const candidateUrl = candidateUrls[i];
    if (!candidateUrl) {
      continue;
    }
    selectedUrl = candidateUrl;

    try {
      const probe = await probeUrlWithSingleByteGet(candidateUrl, ctx);
      let downloadedBytes = probe.downloadedBytes;

      const httpRangeSource: RandomAccessByteSource = {
        totalSize: probe.totalSize,
        async readRange(start: number, endInclusive: number): Promise<Buffer> {
          const buf = await fetchHttpByteRange(probe.finalUrl, start, endInclusive, ctx);
          downloadedBytes += buf.length;
          return buf;
        },
      };

      const summary = await extractWebTemplatesFromSource(httpRangeSource, requestedEntries, {
        destDir,
        force,
        concurrency,
      });

      return {
        mode: "range",
        version: releaseTag,
        normalizedVersion,
        variant,
        destDir,
        sourceUrl: candidateUrl,
        archiveSize: probe.totalSize,
        downloadedBytes,
        extractedFiles: summary.extractedFiles,
        skippedFiles: summary.skippedFiles,
        reusedTailBufferForCentralDirectory: summary.reusedTailBufferForCentralDirectory,
        isZip64: summary.isZip64,
        elapsedMs: Math.round(performance.now() - startTime),
      };
    } catch (error) {
      if (
        error instanceof HttpStatusError &&
        error.status === 404 &&
        i + 1 < candidateUrls.length
      ) {
        continue;
      }

      if (error instanceof RangeNotSupportedError) {
        const fallback = await downloadAndExtractFullArchive(
          selectedUrl,
          destDir,
          requestedEntries,
          expectedSha512,
          force,
          concurrency,
          ctx,
        );

        return {
          mode: "full",
          version: releaseTag,
          normalizedVersion,
          variant,
          destDir,
          sourceUrl: selectedUrl,
          archiveSize: fallback.archiveSize,
          downloadedBytes: fallback.downloadedBytes,
          extractedFiles: fallback.extractedFiles,
          skippedFiles: fallback.skippedFiles,
          reusedTailBufferForCentralDirectory: fallback.reusedTailBufferForCentralDirectory,
          isZip64: fallback.isZip64,
          elapsedMs: Math.round(performance.now() - startTime),
        };
      }

      throw error;
    }
  }

  throw new Error(`Unable to download Godot ${releaseTag} export templates from ${selectedUrl}.`);
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * Formats an `InstallWebTemplatesResult` for human-readable CLI display.
 */
export function formatTemplatesInstallReport(result: InstallWebTemplatesResult): string {
  const modeLabel =
    result.mode === "range"
      ? `HTTP Range (${formatMiB(result.downloadedBytes)} of ${formatMiB(result.archiveSize)})`
      : `full .tpz fallback (${formatMiB(result.downloadedBytes)})`;
  const elapsedSec = (result.elapsedMs / 1000).toFixed(2);

  const lines: string[] = [
    `Godot ${result.version} Web export templates (${result.variant})`,
    `  Destination: ${result.destDir}`,
    `  Transfer:    ${modeLabel} in ${elapsedSec}s`,
    `  Extracted:   ${result.extractedFiles.length > 0 ? result.extractedFiles.join(", ") : "none"}`,
  ];

  if (result.skippedFiles.length > 0) {
    lines.push(`  Up-to-date:  ${result.skippedFiles.join(", ")} (CRC32 verified)`);
  }

  return lines.join("\n");
}

export { RangeNotSupportedError, TemplateIntegrityError };
