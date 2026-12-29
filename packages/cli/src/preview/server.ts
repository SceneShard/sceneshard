import { spawn } from "node:child_process";
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SceneShardConfig } from "../config/schema.js";
import { type ParsedExportPresets, selectWebPreset } from "../godot/export-presets.js";
import { getMimeType } from "./mime.js";

export interface PreviewDirResolution {
  dir: string;
  source: "cli-arg" | "config" | "export-presets";
}

export interface ResolvePreviewDirInput {
  cwd: string;
  /** Optional base directory for resolving explicit CLI `targetDir` (defaults to `cwd`). */
  targetBaseDir?: string;
  targetDir?: string;
  config?: SceneShardConfig;
  exportPresets?: ParsedExportPresets | null;
}

/**
 * Resolves the Godot Web export directory to serve using precedence:
 * 1. Explicit CLI `[dir]` argument
 * 2. `web.exportDir` from `sceneshard.config.ts`
 * 3. `export_path` directory from the Web preset in `export_presets.cfg`
 */
export function resolvePreviewDirectory(
  input: ResolvePreviewDirInput,
): PreviewDirResolution | null {
  if (input.targetDir && input.targetDir.trim().length > 0) {
    const baseDir = input.targetBaseDir ?? input.cwd;
    const dir = isAbsolute(input.targetDir) ? input.targetDir : resolve(baseDir, input.targetDir);
    return { dir, source: "cli-arg" };
  }

  if (input.config?.web.exportDir) {
    const rawDir = input.config.web.exportDir;
    const dir = isAbsolute(rawDir) ? rawDir : resolve(input.cwd, rawDir);
    return { dir, source: "config" };
  }

  if (input.exportPresets) {
    const webPreset = selectWebPreset(input.exportPresets, input.config?.web.preset);
    if (webPreset?.exportDir) {
      const dir = isAbsolute(webPreset.exportDir)
        ? webPreset.exportDir
        : resolve(input.cwd, webPreset.exportDir);
      return { dir, source: "export-presets" };
    }
  }

  return null;
}

export type SafePathResult =
  | { status: "ok"; filePath: string; size: number }
  | { status: "redirect"; location: string }
  | { status: "bad_request"; reason: string }
  | { status: "forbidden"; reason: string }
  | { status: "not_found" };

function isWithinRoot(realRoot: string, candidatePath: string): boolean {
  const rel = relative(realRoot, candidatePath);
  if (rel === "") {
    return true;
  }
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Safely maps an HTTP request URL to a file inside `rootDir`, preventing path traversal
 * (`..`, encoded `%2e%2e`, backslashes, null bytes, and symlinks pointing outside `rootDir`).
 */
export function resolveSafeFilePath(rootDir: string, rawUrl: string): SafePathResult {
  // Reject raw backslashes or traversal patterns before URL parsing normalizes them away.
  const rawPathPart = (rawUrl.split("?")[0] ?? "/").split("#")[0] ?? "/";

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathPart);
  } catch {
    return { status: "bad_request", reason: "Malformed URL encoding." };
  }

  if (decoded.includes("\0")) {
    return { status: "bad_request", reason: "Null bytes are not allowed in request paths." };
  }

  if (decoded.includes("\\")) {
    return { status: "forbidden", reason: "Backslashes are not allowed in request paths." };
  }

  const segments = decoded.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      return { status: "forbidden", reason: "Path traversal is not allowed." };
    }
  }

  const realRoot = realpathSync(rootDir);
  const relativeRequestPath = decoded.replace(/^\/+/, "");
  const resolvedCandidate = resolve(realRoot, relativeRequestPath);

  if (!isWithinRoot(realRoot, resolvedCandidate)) {
    return { status: "forbidden", reason: "Resolved path escapes preview root directory." };
  }

  if (!existsSync(resolvedCandidate)) {
    return { status: "not_found" };
  }

  let realCandidate: string;
  try {
    realCandidate = realpathSync(resolvedCandidate);
  } catch {
    return { status: "not_found" };
  }

  if (!isWithinRoot(realRoot, realCandidate)) {
    return { status: "forbidden", reason: "Symlink target escapes preview root directory." };
  }

  const stat = statSync(realCandidate);
  if (stat.isDirectory()) {
    const indexPath = join(realCandidate, "index.html");
    if (!existsSync(indexPath)) {
      return { status: "not_found" };
    }

    // Redirect `/subdir` -> `/subdir/` so relative asset paths resolve inside the subdirectory.
    if (decoded !== "/" && !decoded.endsWith("/")) {
      const normalizedRedirect = `${decoded.replace(/\/+/g, "/")}/`;
      return { status: "redirect", location: normalizedRedirect };
    }

    const realIndex = realpathSync(indexPath);
    if (!isWithinRoot(realRoot, realIndex)) {
      return { status: "forbidden", reason: "Index symlink escapes preview root directory." };
    }
    const indexStat = statSync(realIndex);
    if (!indexStat.isFile()) {
      return { status: "not_found" };
    }

    return { status: "ok", filePath: realIndex, size: indexStat.size };
  }

  if (!stat.isFile()) {
    return { status: "not_found" };
  }

  return { status: "ok", filePath: realCandidate, size: stat.size };
}

export interface PreviewHandlerOptions {
  /** Root directory containing the exported Godot 4 Web build. */
  rootDir: string;
  /** Whether to send COOP/COEP cross-origin isolation headers (default: `true`). */
  coopCoep?: boolean;
  /** Optional request logger callback. */
  onRequest?: (info: { method: string; url: string; statusCode: number }) => void;
}

function applySecurityHeaders(res: ServerResponse, coopCoep: boolean): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (coopCoep) {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  }
}

function isRootFaviconRequest(rawUrl: string): boolean {
  const rawPathPart = (rawUrl.split("?")[0] ?? "/").split("#")[0] ?? "/";
  try {
    return decodeURIComponent(rawPathPart) === "/favicon.ico";
  } catch {
    return false;
  }
}

/**
 * Creates a zero-dependency Node HTTP request handler for previewing Godot 4 Web builds.
 */
export function createPreviewHandler(
  options: PreviewHandlerOptions,
): (req: IncomingMessage, res: ServerResponse) => void {
  const rootDir = resolve(options.rootDir);
  const coopCoep = options.coopCoep ?? true;

  return (req: IncomingMessage, res: ServerResponse): void => {
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";

    applySecurityHeaders(res, coopCoep);

    const finishText = (
      statusCode: number,
      body: string,
      extraHeaders?: Record<string, string>,
    ) => {
      if (extraHeaders) {
        for (const [key, value] of Object.entries(extraHeaders)) {
          res.setHeader(key, value);
        }
      }
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Length", Buffer.byteLength(body));
      res.statusCode = statusCode;
      options.onRequest?.({ method, url: rawUrl, statusCode });
      if (method === "HEAD") {
        res.end();
      } else {
        res.end(body);
      }
    };

    if (method !== "GET" && method !== "HEAD") {
      finishText(405, "Method Not Allowed\n", { Allow: "GET, HEAD" });
      return;
    }

    const resolved = resolveSafeFilePath(rootDir, rawUrl);

    switch (resolved.status) {
      case "bad_request":
        finishText(400, `Bad Request: ${resolved.reason}\n`);
        return;
      case "forbidden":
        finishText(403, `Forbidden: ${resolved.reason}\n`);
        return;
      case "not_found":
        if (isRootFaviconRequest(rawUrl)) {
          res.statusCode = 204;
          options.onRequest?.({ method, url: rawUrl, statusCode: 204 });
          res.end();
          return;
        }
        finishText(404, "Not Found\n");
        return;
      case "redirect":
        res.statusCode = 302;
        res.setHeader("Location", resolved.location);
        res.setHeader("Content-Length", 0);
        options.onRequest?.({ method, url: rawUrl, statusCode: 302 });
        res.end();
        return;
      case "ok": {
        const mimeType = getMimeType(resolved.filePath);
        res.statusCode = 200;
        res.setHeader("Content-Type", mimeType);
        res.setHeader("Content-Length", resolved.size);
        options.onRequest?.({ method, url: rawUrl, statusCode: 200 });

        if (method === "HEAD") {
          res.end();
          return;
        }

        const stream = createReadStream(resolved.filePath);
        stream.on("error", () => {
          if (!res.headersSent) {
            finishText(500, "Internal Server Error\n");
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return;
      }
    }
  };
}

export interface StartPreviewServerOptions {
  /** Directory to serve. Must exist and be a directory. */
  rootDir: string;
  /** Host interface to bind (default: `"127.0.0.1"`). */
  host?: string;
  /** Port to listen on (default: `8080`; pass `0` for an ephemeral port). */
  port?: number;
  /** Serve COOP/COEP headers (default: `true`). */
  coopCoep?: boolean;
  /** Optional request logging callback. */
  onRequest?: (info: { method: string; url: string; statusCode: number }) => void;
}

export interface RunningPreviewServer {
  server: Server;
  host: string;
  port: number;
  url: string;
  rootDir: string;
  coopCoep: boolean;
  close: () => Promise<void>;
}

/**
 * Starts the local HTTP preview server for a Godot 4 Web build directory.
 */
export async function startPreviewServer(
  options: StartPreviewServerOptions,
): Promise<RunningPreviewServer> {
  const rootDir = resolve(options.rootDir);
  if (!existsSync(rootDir)) {
    throw new Error(`Preview directory does not exist: ${rootDir}`);
  }
  const stat = statSync(rootDir);
  if (!stat.isDirectory()) {
    throw new Error(`Preview path is not a directory: ${rootDir}`);
  }

  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 8080;
  const coopCoep = options.coopCoep ?? true;

  const handler = createPreviewHandler({
    rootDir,
    coopCoep,
    ...(options.onRequest ? { onRequest: options.onRequest } : {}),
  });

  const server = createServer(handler);

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      rejectPromise(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const address = server.address() as AddressInfo | null;
  if (!address || typeof address === "string") {
    throw new Error("Failed to determine bound preview server address.");
  }

  const displayHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  const formattedHost = displayHost.includes(":") ? `[${displayHost}]` : displayHost;
  const url = `http://${formattedHost}:${address.port}/`;

  return {
    server,
    host,
    port: address.port,
    url,
    rootDir,
    coopCoep,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err) {
            rejectClose(err);
          } else {
            resolveClose();
          }
        });
        server.closeAllConnections();
      }),
  };
}

/**
 * Best-effort opens `url` in the system's default browser.
 */
export function openBrowser(url: string): boolean {
  try {
    let command: string;
    let args: string[];

    if (process.platform === "darwin") {
      command = "open";
      args = [url];
    } else if (process.platform === "win32") {
      command = "cmd";
      args = ["/c", "start", "", url];
    } else {
      command = "xdg-open";
      args = [url];
    }

    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      // Ignore missing browser opener binaries in headless environments.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats a path cleanly for display relative to `cwd` when inside `cwd`.
 */
export function formatDisplayPath(cwd: string, targetPath: string): string {
  const rel = relative(cwd, targetPath);
  if (rel === "") {
    return ".";
  }
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    return rel.split(sep).join("/");
  }
  return targetPath;
}
