import { existsSync, readdirSync } from "node:fs";
import { loadConfig, resolveProjectAndConfigPaths } from "../config/loader.js";
import type { SceneShardConfig } from "../config/schema.js";
import {
  readExportPresets,
  requiresCrossOriginIsolation,
  selectWebPreset,
} from "../godot/export-presets.js";
import {
  formatDisplayPath,
  openBrowser,
  type RunningPreviewServer,
  resolvePreviewDirectory,
  startPreviewServer,
} from "../preview/server.js";

export interface PreviewCommandOptions {
  /** Optional explicit directory to serve (positional `[dir]` argument). */
  targetDir?: string;
  /** Working directory for locating `sceneshard.config.ts` and `export_presets.cfg`. */
  cwd?: string;
  /** Optional explicit config file path. */
  configFile?: string;
  /** Port override (defaults to config `preview.port` or `8080`). */
  port?: number;
  /** Host override (defaults to config `preview.host` or `"127.0.0.1"`). */
  host?: string;
  /** Explicit COOP/COEP override (`true` or `false`; defaults to config `preview.coopCoep` or `true`). */
  coopCoep?: boolean;
  /** Open the local preview URL in the default browser after starting. */
  open?: boolean;
  /** Optional log writer (defaults to `console.log`). */
  log?: (message: string) => void;
  /** Optional warning writer (defaults to `console.warn`). */
  warn?: (message: string) => void;
}

export interface StartedPreviewCommand {
  server: RunningPreviewServer;
  source: "cli-arg" | "config" | "export-presets";
  warnings: string[];
}

/**
 * Resolves preview directory and options, validates build/COOP-COEP compatibility,
 * and starts the local HTTP preview server.
 */
export async function startPreviewCommand(
  options: PreviewCommandOptions = {},
): Promise<StartedPreviewCommand> {
  const {
    invocationCwd,
    projectDir: cwd,
    resolvedConfigFile,
  } = resolveProjectAndConfigPaths({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.configFile !== undefined ? { configFile: options.configFile } : {}),
  });
  const displayBase = options.cwd !== undefined ? cwd : invocationCwd;
  const log = options.log ?? ((msg: string) => console.log(msg));
  const warn = options.warn ?? ((msg: string) => console.warn(msg));
  const warnings: string[] = [];

  let config: SceneShardConfig | undefined;
  const loaded = await loadConfig(cwd, resolvedConfigFile);
  if (loaded) {
    if (!loaded.validation.valid) {
      const details = loaded.validation.issues
        .filter((i) => i.severity === "error")
        .map((i) => `${i.path}: ${i.message}`)
        .join("; ");
      throw new Error(`Invalid configuration in ${loaded.path}: ${details}`);
    }
    config = loaded.config;
  }

  const exportPresets = readExportPresets(cwd);
  const resolvedDir = resolvePreviewDirectory({
    cwd,
    targetBaseDir: displayBase,
    ...(options.targetDir ? { targetDir: options.targetDir } : {}),
    ...(config ? { config } : {}),
    exportPresets,
  });

  if (!resolvedDir) {
    throw new Error(
      "Could not determine a Godot Web export directory to preview. Pass a directory (`sceneshard preview ./build/web`), configure `web.exportDir` in sceneshard.config.ts (`sceneshard init`), or set `export_path` on a Web preset in export_presets.cfg.",
    );
  }

  if (!existsSync(resolvedDir.dir)) {
    throw new Error(
      `Web export directory does not exist: ${resolvedDir.dir}. Export your Godot 4 Web build first or pass an existing directory to \`sceneshard preview <dir>\`.`,
    );
  }

  const port = options.port ?? config?.preview?.port ?? 8080;
  const host = options.host ?? config?.preview?.host ?? "127.0.0.1";
  const coopCoep = options.coopCoep ?? config?.preview?.coopCoep ?? true;

  // Warn if disabling COOP/COEP when export_presets.cfg enables threads or GDExtension
  if (!coopCoep && exportPresets) {
    const webPreset = selectWebPreset(exportPresets, config?.web.preset);
    if (webPreset && requiresCrossOriginIsolation(webPreset)) {
      warnings.push(
        `COOP/COEP headers are disabled, but Web preset "${webPreset.name}" enables thread or GDExtension support. Browser execution may fail with SharedArrayBuffer errors.`,
      );
    }
  }

  // Inspect directory for standard Godot Web artifacts
  const entries = readdirSync(resolvedDir.dir);
  const hasIndexHtml = entries.includes("index.html");
  const wasmCount = entries.filter((f) => f.toLowerCase().endsWith(".wasm")).length;
  const pckCount = entries.filter((f) => f.toLowerCase().endsWith(".pck")).length;

  if (!hasIndexHtml) {
    warnings.push(
      `No index.html found in ${formatDisplayPath(displayBase, resolvedDir.dir)}. Requests to "/" will return 404 until a Godot Web build is exported there.`,
    );
  }

  const server = await startPreviewServer({
    rootDir: resolvedDir.dir,
    host,
    port,
    coopCoep,
    onRequest: ({ method, url, statusCode }) => {
      log(`  ${statusCode} ${method} ${url}`);
    },
  });

  const displayDir = formatDisplayPath(displayBase, server.rootDir);
  const sourceLabel =
    resolvedDir.source === "cli-arg"
      ? "CLI argument"
      : resolvedDir.source === "config"
        ? "sceneshard.config.ts"
        : "export_presets.cfg";

  log(`SceneShard Preview Server running at ${server.url}`);
  log(`  Directory: ${displayDir} (from ${sourceLabel})`);
  log(
    `  Headers:   ${server.coopCoep ? "COOP: same-origin, COEP: require-corp, Cache-Control: no-store" : "COOP/COEP disabled (--no-coop-coep), Cache-Control: no-store"}`,
  );
  log(
    `  Artifacts: index.html=${hasIndexHtml ? "yes" : "no"}, .wasm=${wasmCount}, .pck=${pckCount}`,
  );

  for (const w of warnings) {
    warn(`Warning: ${w}`);
  }

  if (options.open) {
    openBrowser(server.url);
  }

  return {
    server,
    source: resolvedDir.source,
    warnings,
  };
}
