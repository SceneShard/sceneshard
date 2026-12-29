import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startPreviewCommand } from "../src/commands/preview.js";
import { parseExportPresets } from "../src/godot/export-presets.js";
import { getMimeType } from "../src/preview/mime.js";
import {
  type RunningPreviewServer,
  resolvePreviewDirectory,
  startPreviewServer,
} from "../src/preview/server.js";

const tempDirs: string[] = [];
const activeServers: RunningPreviewServer[] = [];

function makeTempDir(prefix = "sceneshard-preview-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeMockWebBuild(rootDir: string): void {
  mkdirSync(join(rootDir, "assets"), { recursive: true });
  writeFileSync(
    join(rootDir, "index.html"),
    "<!doctype html><html><head><title>Godot Web</title></head><body>OK</body></html>\n",
    "utf8",
  );
  // Minimal valid WebAssembly magic header
  writeFileSync(
    join(rootDir, "game.wasm"),
    Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
  );
  writeFileSync(join(rootDir, "game.pck"), Buffer.from("GDPC-mock-pack"));
  writeFileSync(join(rootDir, "game.js"), "console.log('godot');\n", "utf8");
  writeFileSync(join(rootDir, "manifest.json"), '{"name":"Godot"}\n', "utf8");
  writeFileSync(join(rootDir, "icon.svg"), "<svg></svg>\n", "utf8");
  writeFileSync(join(rootDir, "assets", "info.txt"), "nested-asset", "utf8");
}

/**
 * Issues a raw HTTP request preserving exact unnormalized path segments (e.g. `/../secret.txt`),
 * unlike `fetch()` which normalizes `..` client-side before sending the request line.
 */
function rawHttpRequest(
  port: number,
  path: string,
  method = "GET",
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolvePromise({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MIME types & preview directory resolution", () => {
  it("maps Godot 4 Web export extensions accurately", () => {
    expect(getMimeType("game.wasm")).toBe("application/wasm");
    expect(getMimeType("game.pck")).toBe("application/octet-stream");
    expect(getMimeType("game.js")).toBe("text/javascript; charset=utf-8");
    expect(getMimeType("manifest.json")).toBe("application/json; charset=utf-8");
    expect(getMimeType("icon.svg")).toBe("image/svg+xml");
    expect(getMimeType("unknown.xyz")).toBe("application/octet-stream");
  });

  it("resolves preview dir in order: CLI arg > sceneshard.config.ts > export_presets.cfg", () => {
    const cwd = "/workspace/game";
    const presets = parseExportPresets(
      '[preset.0]\nname="Web"\nplatform="Web"\nexport_path="presets-out/index.html"\n',
    );
    const config = {
      project: { name: "Test" },
      web: { exportDir: "config-out" },
    };

    expect(
      resolvePreviewDirectory({ cwd, targetDir: "cli-out", config, exportPresets: presets }),
    ).toEqual({ dir: "/workspace/game/cli-out", source: "cli-arg" });

    expect(resolvePreviewDirectory({ cwd, config, exportPresets: presets })).toEqual({
      dir: "/workspace/game/config-out",
      source: "config",
    });

    expect(resolvePreviewDirectory({ cwd, exportPresets: presets })).toEqual({
      dir: "/workspace/game/presets-out",
      source: "export-presets",
    });

    expect(resolvePreviewDirectory({ cwd })).toBeNull();
  });
});

describe("preview HTTP server (ephemeral port)", () => {
  it("serves index.html, .wasm, .pck, .js, .json, and .svg with COOP/COEP and Cache-Control: no-store", async () => {
    const dir = makeTempDir();
    writeMockWebBuild(dir);

    const server = await startPreviewServer({ rootDir: dir, host: "127.0.0.1", port: 0 });
    activeServers.push(server);

    const rootRes = await rawHttpRequest(server.port, "/");
    expect(rootRes.statusCode).toBe(200);
    expect(rootRes.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(rootRes.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(rootRes.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(rootRes.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(rootRes.headers["cache-control"]).toBe("no-store");
    expect(rootRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(rootRes.body.toString("utf8")).toContain("Godot Web");

    const wasmRes = await rawHttpRequest(server.port, "/game.wasm");
    expect(wasmRes.statusCode).toBe(200);
    expect(wasmRes.headers["content-type"]).toBe("application/wasm");
    expect(wasmRes.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(wasmRes.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(wasmRes.headers["cache-control"]).toBe("no-store");
    expect(wasmRes.body.subarray(0, 4)).toEqual(Buffer.from([0x00, 0x61, 0x73, 0x6d]));

    const headWasm = await rawHttpRequest(server.port, "/game.wasm", "HEAD");
    expect(headWasm.statusCode).toBe(200);
    expect(headWasm.headers["content-type"]).toBe("application/wasm");
    expect(headWasm.headers["content-length"]).toBe("8");
    expect(headWasm.body.length).toBe(0);

    const pckRes = await rawHttpRequest(server.port, "/game.pck");
    expect(pckRes.statusCode).toBe(200);
    expect(pckRes.headers["content-type"]).toBe("application/octet-stream");
    expect(pckRes.body.toString("utf8")).toBe("GDPC-mock-pack");

    const jsRes = await rawHttpRequest(server.port, "/game.js");
    expect(jsRes.headers["content-type"]).toBe("text/javascript; charset=utf-8");

    const jsonRes = await rawHttpRequest(server.port, "/manifest.json");
    expect(jsonRes.headers["content-type"]).toBe("application/json; charset=utf-8");

    const svgRes = await rawHttpRequest(server.port, "/icon.svg");
    expect(svgRes.headers["content-type"]).toBe("image/svg+xml");
  });

  it("omits COOP/COEP headers when coopCoep is false (--no-coop-coep) while preserving Cache-Control: no-store", async () => {
    const dir = makeTempDir();
    writeMockWebBuild(dir);

    const server = await startPreviewServer({
      rootDir: dir,
      host: "127.0.0.1",
      port: 0,
      coopCoep: false,
    });
    activeServers.push(server);

    const res = await rawHttpRequest(server.port, "/game.wasm");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/wasm");
    expect(res.headers["cross-origin-opener-policy"]).toBeUndefined();
    expect(res.headers["cross-origin-embedder-policy"]).toBeUndefined();
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("rejects path traversal attempts, encoded traversal, null bytes, and escaping symlinks", async () => {
    const parentDir = makeTempDir("sceneshard-traversal-");
    const secretFile = join(parentDir, "secret.txt");
    writeFileSync(secretFile, "TOP-SECRET-DATA", "utf8");

    const webDir = join(parentDir, "web");
    mkdirSync(webDir, { recursive: true });
    writeMockWebBuild(webDir);
    symlinkSync(secretFile, join(webDir, "escape-link.txt"));

    const server = await startPreviewServer({ rootDir: webDir, host: "127.0.0.1", port: 0 });
    activeServers.push(server);

    const traversalPaths = [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/assets/../../secret.txt",
      "/..\\secret.txt",
      "/escape-link.txt",
    ];

    for (const attackPath of traversalPaths) {
      const res = await rawHttpRequest(server.port, attackPath);
      expect(res.statusCode, `Expected 403 for ${attackPath}`).toBe(403);
      expect(res.body.toString("utf8")).not.toContain("TOP-SECRET-DATA");
    }

    const nullByteRes = await rawHttpRequest(server.port, "/index.html%00.txt");
    expect(nullByteRes.statusCode).toBe(400);

    const malformedRes = await rawHttpRequest(server.port, "/%E0%A4%A");
    expect(malformedRes.statusCode).toBe(400);
  });

  it("returns 204 No Content for missing /favicon.ico without aliasing index.icon.png, and serves 200 when favicon.ico exists", async () => {
    const dir = makeTempDir();
    writeMockWebBuild(dir);
    writeFileSync(join(dir, "index.icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const requestEvents: Array<{ method: string; url: string; statusCode: number }> = [];
    const server = await startPreviewServer({
      rootDir: dir,
      host: "127.0.0.1",
      port: 0,
      onRequest: (info) => requestEvents.push(info),
    });
    activeServers.push(server);

    const missingFavicon = await rawHttpRequest(server.port, "/favicon.ico");
    expect(missingFavicon.statusCode).toBe(204);
    expect(missingFavicon.body.length).toBe(0);
    expect(missingFavicon.headers["cross-origin-opener-policy"]).toBe("same-origin");

    const missingFaviconWithQuery = await rawHttpRequest(server.port, "/favicon.ico?v=1");
    expect(missingFaviconWithQuery.statusCode).toBe(204);
    expect(missingFaviconWithQuery.body.length).toBe(0);

    const headFavicon = await rawHttpRequest(server.port, "/favicon.ico", "HEAD");
    expect(headFavicon.statusCode).toBe(204);
    expect(headFavicon.body.length).toBe(0);

    // Subdirectory or other missing .ico paths still return 404
    const nestedFavicon = await rawHttpRequest(server.port, "/assets/favicon.ico");
    expect(nestedFavicon.statusCode).toBe(404);

    // If an actual favicon.ico file exists on disk, serve it normally with 200 image/x-icon
    const icoBytes = Buffer.from([0x00, 0x00, 0x01, 0x00]);
    writeFileSync(join(dir, "favicon.ico"), icoBytes);

    const presentFavicon = await rawHttpRequest(server.port, "/favicon.ico");
    expect(presentFavicon.statusCode).toBe(200);
    expect(presentFavicon.headers["content-type"]).toBe("image/x-icon");
    expect(presentFavicon.body).toEqual(icoBytes);

    expect(requestEvents).toContainEqual({
      method: "GET",
      url: "/favicon.ico",
      statusCode: 204,
    });
  });

  it("returns 404 for missing files and 405 for unsupported HTTP methods", async () => {
    const dir = makeTempDir();
    writeMockWebBuild(dir);

    const server = await startPreviewServer({ rootDir: dir, host: "127.0.0.1", port: 0 });
    activeServers.push(server);

    const notFound = await rawHttpRequest(server.port, "/does-not-exist.wasm");
    expect(notFound.statusCode).toBe(404);

    const methodNotAllowed = await rawHttpRequest(server.port, "/", "POST");
    expect(methodNotAllowed.statusCode).toBe(405);
    expect(methodNotAllowed.headers.allow).toBe("GET, HEAD");
  });

  it("warns via startPreviewCommand when --no-coop-coep is used on a threaded Web preset", async () => {
    const projectDir = makeTempDir("sceneshard-cmd-");
    const buildDir = join(projectDir, "build", "web");
    mkdirSync(buildDir, { recursive: true });
    writeMockWebBuild(buildDir);
    writeFileSync(
      join(projectDir, "export_presets.cfg"),
      [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'export_path="build/web/index.html"',
        "",
        "[preset.0.options]",
        "variant/thread_support=true",
        "",
      ].join("\n"),
      "utf8",
    );

    const logs: string[] = [];
    const warnings: string[] = [];
    const started = await startPreviewCommand({
      cwd: projectDir,
      port: 0,
      coopCoep: false,
      log: (msg) => logs.push(msg),
      warn: (msg) => warnings.push(msg),
    });
    activeServers.push(started.server);

    expect(started.source).toBe("export-presets");
    expect(started.warnings.some((w) => w.includes("SharedArrayBuffer"))).toBe(true);
    expect(warnings.some((w) => w.includes("SharedArrayBuffer"))).toBe(true);
  });

  it("anchors preview project resolution to dirname(configPath) when --config is passed without --dir", async () => {
    const repoRoot = makeTempDir("sceneshard-preview-repo-");
    const subProjectDir = join(repoRoot, "games", "xiang-qi");
    const subBuildDir = join(subProjectDir, "build", "web");
    mkdirSync(subBuildDir, { recursive: true });
    writeMockWebBuild(subBuildDir);

    writeFileSync(
      join(subProjectDir, "sceneshard.config.ts"),
      [
        'import { defineConfig } from "sceneshard";',
        "export default defineConfig({",
        '  project: { name: "Xiang Qi" },',
        '  web: { preset: "Web", exportDir: "build/web", godotVersion: "4.6" },',
        "  preview: { port: 0, coopCoep: true },",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    const originalCwd = process.cwd();
    const logs: string[] = [];
    try {
      process.chdir(repoRoot);
      const started = await startPreviewCommand({
        configFile: "games/xiang-qi/sceneshard.config.ts",
        port: 0,
        log: (msg) => logs.push(msg),
      });
      activeServers.push(started.server);

      expect(started.source).toBe("config");
      expect(started.server.rootDir).toBe(realpathSync(subBuildDir));
      expect(logs.some((line) => line.includes("games/xiang-qi/build/web"))).toBe(true);

      const res = await rawHttpRequest(started.server.port, "/");
      expect(res.statusCode).toBe(200);
      expect(res.body.toString("utf8")).toContain("Godot Web");

      // Explicit positional `[dir]` still resolves relative to caller's working directory (repoRoot)
      const overrideBuildDir = join(repoRoot, "override-web");
      mkdirSync(overrideBuildDir, { recursive: true });
      writeMockWebBuild(overrideBuildDir);

      const startedWithTarget = await startPreviewCommand({
        targetDir: "override-web",
        configFile: "games/xiang-qi/sceneshard.config.ts",
        port: 0,
        log: () => {},
      });
      activeServers.push(startedWithTarget.server);

      expect(startedWithTarget.source).toBe("cli-arg");
      expect(startedWithTarget.server.rootDir).toBe(realpathSync(overrideBuildDir));
    } finally {
      process.chdir(originalCwd);
    }
  });
});
