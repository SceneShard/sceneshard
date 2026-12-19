import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, normalize, resolve } from "node:path";
import { loadConfig } from "../config/loader.js";
import type { SceneShardConfig } from "../config/schema.js";
import {
  type GodotExportPreset,
  readExportPresets,
  requiresCrossOriginIsolation,
  selectWebPreset,
} from "../godot/export-presets.js";
import { readProjectGodot } from "../godot/project.js";
import { probeLocalToolchain, type ToolchainProber } from "../toolchain/probe.js";

export type CheckStatus = "pass" | "warn" | "fail" | "info";

export type CheckCategory = "project" | "config" | "web-export" | "toolchain";

export interface DoctorCheck {
  id: string;
  category: CheckCategory;
  status: CheckStatus;
  title: string;
  message: string;
  remediation?: string;
}

export interface DoctorSummary {
  pass: number;
  warn: number;
  fail: number;
  info: number;
}

export interface DoctorReport {
  ok: boolean;
  cwd: string;
  checks: DoctorCheck[];
  summary: DoctorSummary;
}

export interface DoctorOptions {
  /** Project directory to inspect (defaults to `process.cwd()`). */
  cwd?: string;
  /** Optional explicit path to `sceneshard.config.ts`. */
  configFile?: string;
  /** Injectable local toolchain prober (defaults to `probeLocalToolchain`). */
  probeToolchain?: ToolchainProber;
}

function summarizeWebExportDir(dirPath: string): {
  exists: boolean;
  hasIndexHtml: boolean;
  wasmFiles: string[];
  pckFiles: string[];
} {
  if (!existsSync(dirPath)) {
    return { exists: false, hasIndexHtml: false, wasmFiles: [], pckFiles: [] };
  }
  try {
    if (!statSync(dirPath).isDirectory()) {
      return { exists: false, hasIndexHtml: false, wasmFiles: [], pckFiles: [] };
    }
    const entries = readdirSync(dirPath);
    const hasIndexHtml = entries.includes("index.html");
    const wasmFiles = entries.filter((name) => name.toLowerCase().endsWith(".wasm"));
    const pckFiles = entries.filter((name) => name.toLowerCase().endsWith(".pck"));
    return { exists: true, hasIndexHtml, wasmFiles, pckFiles };
  } catch {
    return { exists: false, hasIndexHtml: false, wasmFiles: [], pckFiles: [] };
  }
}

function normalizeRelative(cwd: string, p: string): string {
  return normalize(isAbsolute(p) ? p : resolve(cwd, p));
}

/**
 * Runs SceneShard project, Web export preset, and local toolchain diagnostics.
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const checks: DoctorCheck[] = [];
  const prober = options.probeToolchain ?? probeLocalToolchain;

  // 1. Inspect project.godot
  const project = readProjectGodot(cwd);
  if (!project) {
    checks.push({
      id: "project.exists",
      category: "project",
      status: "fail",
      title: "project.godot",
      message: `No project.godot found in ${cwd}.`,
      remediation: "Run `sceneshard doctor` from your Godot 4 project root or pass `--dir <path>`.",
    });
  } else {
    checks.push({
      id: "project.exists",
      category: "project",
      status: "pass",
      title: "project.godot",
      message: `Found project.godot${project.name ? ` ("${project.name}")` : ""}.`,
    });

    if (project.isGodot4) {
      checks.push({
        id: "project.godot-version",
        category: "project",
        status: "pass",
        title: "Godot 4 compatibility",
        message: `Godot ${project.godotVersion ?? "4.x"} detected (config_version=${project.configVersion ?? "unknown"}).`,
      });
    } else {
      checks.push({
        id: "project.godot-version",
        category: "project",
        status: "fail",
        title: "Godot 4 compatibility",
        message: `Unsupported Godot project version (config_version=${project.configVersion ?? "unknown"}, features=${project.features.join(", ") || "none"}).`,
        remediation: "Upgrade the project to Godot 4.x (config_version=5) to use SceneShard.",
      });
    }

    if (!project.name) {
      checks.push({
        id: "project.name",
        category: "project",
        status: "warn",
        title: "Project name",
        message: "[application] config/name is missing in project.godot.",
        remediation:
          'Set Application -> Config -> Name in Project Settings (or `config/name="..."`).',
      });
    }

    if (
      (project.rendererFeature === "Forward Plus" || project.rendererFeature === "Mobile") &&
      project.webRenderingMethod !== "gl_compatibility"
    ) {
      checks.push({
        id: "project.web-renderer",
        category: "project",
        status: "warn",
        title: "Web renderer",
        message: `Project defaults to "${project.rendererFeature}" without an explicit Web Compatibility override.`,
        remediation:
          'Godot 4 Web exports use the Compatibility (WebGL2) renderer. Verify `rendering/renderer/rendering_method.web="gl_compatibility"` or test your export under GL Compatibility.',
      });
    }
  }

  // 2. Inspect sceneshard.config.ts
  let loadedConfig: SceneShardConfig | undefined;
  try {
    const configResult = await loadConfig(cwd, options.configFile);
    if (!configResult) {
      checks.push({
        id: "config.exists",
        category: "config",
        status: "warn",
        title: "sceneshard.config.ts",
        message: "No sceneshard.config.ts found in project root.",
        remediation: "Run `sceneshard init` to generate a typed sceneshard.config.ts.",
      });
    } else {
      const errors = configResult.validation.issues.filter((i) => i.severity === "error");
      const warnings = configResult.validation.issues.filter((i) => i.severity === "warning");

      if (!configResult.validation.valid) {
        const formatted = errors.map((e) => `${e.path}: ${e.message}`).join("; ");
        checks.push({
          id: "config.valid",
          category: "config",
          status: "fail",
          title: "sceneshard.config.ts",
          message: `Invalid configuration in ${configResult.path}: ${formatted}`,
          remediation:
            "Fix the reported fields in sceneshard.config.ts and re-run `sceneshard doctor`.",
        });
      } else {
        loadedConfig = configResult.config;
        checks.push({
          id: "config.valid",
          category: "config",
          status: warnings.length > 0 ? "warn" : "pass",
          title: "sceneshard.config.ts",
          message:
            warnings.length > 0
              ? `Loaded ${configResult.path} with ${warnings.length} warning(s): ${warnings.map((w) => `${w.path}: ${w.message}`).join("; ")}`
              : `Loaded valid config (${configResult.path}).`,
        });
      }
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    checks.push({
      id: "config.load",
      category: "config",
      status: "fail",
      title: "sceneshard.config.ts",
      message: `Failed to load configuration: ${msg}`,
      remediation:
        "Verify syntax and exports in sceneshard.config.ts (default export via `defineConfig(...)`).",
    });
  }

  // 3. Inspect export_presets.cfg for Godot 4 Web export readiness
  const exportPresets = readExportPresets(cwd);
  let selectedWebPreset: GodotExportPreset | null = null;

  if (!exportPresets) {
    checks.push({
      id: "web.export-presets",
      category: "web-export",
      status: "warn",
      title: "export_presets.cfg",
      message: "No export_presets.cfg found.",
      remediation:
        "Open Godot Editor -> Project -> Export -> Add... -> Web, set an Export Path (e.g. build/web/index.html), and save.",
    });
  } else if (exportPresets.webPresets.length === 0) {
    checks.push({
      id: "web.preset",
      category: "web-export",
      status: "fail",
      title: "Godot Web export preset",
      message: `export_presets.cfg defines ${exportPresets.presets.length} preset(s), but none target platform="Web".`,
      remediation:
        "In Godot Editor, go to Project -> Export -> Add... -> Web to create a Web export preset.",
    });
  } else {
    const requestedPresetName = loadedConfig?.web.preset;
    const exactMatch = requestedPresetName
      ? exportPresets.webPresets.find((preset) => preset.name === requestedPresetName)
      : undefined;

    if (requestedPresetName && !exactMatch) {
      checks.push({
        id: "web.preset",
        category: "web-export",
        status: "fail",
        title: "Godot Web export preset",
        message: `Configured web.preset "${requestedPresetName}" was not found among Web presets (${exportPresets.webPresets.map((p) => `"${p.name}"`).join(", ")}).`,
        remediation: `Update web.preset in sceneshard.config.ts or rename your Web preset in export_presets.cfg to "${requestedPresetName}".`,
      });
      selectedWebPreset = selectWebPreset(exportPresets);
    } else {
      selectedWebPreset = exactMatch ?? selectWebPreset(exportPresets);
      if (selectedWebPreset) {
        checks.push({
          id: "web.preset",
          category: "web-export",
          status: "pass",
          title: "Godot Web export preset",
          message: `Found Web preset "${selectedWebPreset.name}" (preset.${selectedWebPreset.index}).`,
        });
      }
    }

    if (selectedWebPreset) {
      if (!selectedWebPreset.exportDir) {
        checks.push({
          id: "web.export-path",
          category: "web-export",
          status: "fail",
          title: "Web export_path",
          message: `Web preset "${selectedWebPreset.name}" has an empty or unconfigured export_path.`,
          remediation:
            'Set Export Path on the Web preset in Godot (e.g. "build/web/index.html") so headless exports and `sceneshard preview` know where builds are written.',
        });
      } else {
        const configDir = loadedConfig?.web.exportDir;
        const mismatch =
          configDir !== undefined &&
          normalizeRelative(cwd, configDir) !== normalizeRelative(cwd, selectedWebPreset.exportDir);

        checks.push({
          id: "web.export-path",
          category: "web-export",
          status: mismatch ? "warn" : "pass",
          title: "Web export_path",
          message: mismatch
            ? `export_presets.cfg writes to "${selectedWebPreset.exportDir}" (${selectedWebPreset.exportPath}), while sceneshard.config.ts expects "${configDir}".`
            : `Web preset exports to "${selectedWebPreset.exportPath}" (dir: "${selectedWebPreset.exportDir}").`,
          ...(mismatch
            ? {
                remediation:
                  "Align `web.exportDir` in sceneshard.config.ts with your Web preset's `export_path` directory.",
              }
            : {}),
        });
      }

      // Cross-origin isolation requirements (variant/thread_support & variant/extensions_support)
      const needsIsolation = requiresCrossOriginIsolation(selectedWebPreset);
      const threadSupport = selectedWebPreset.webOptions?.threadSupport ?? false;
      const extensionsSupport = selectedWebPreset.webOptions?.extensionsSupport ?? false;

      if (needsIsolation) {
        const flags: string[] = [];
        if (threadSupport) {
          flags.push("variant/thread_support=true");
        }
        if (extensionsSupport) {
          flags.push("variant/extensions_support=true");
        }

        if (loadedConfig?.preview?.coopCoep === false) {
          checks.push({
            id: "web.cross-origin-isolation",
            category: "web-export",
            status: "fail",
            title: "Cross-origin isolation (COOP/COEP)",
            message: `Web preset enables ${flags.join(" and ")}, which requires SharedArrayBuffer (COOP/COEP), but sceneshard.config.ts sets preview.coopCoep = false.`,
            remediation:
              "Set `preview.coopCoep: true` (or remove the override) so `sceneshard preview` sends Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy headers, or disable threads/GDExtension in your Web export preset.",
          });
        } else {
          checks.push({
            id: "web.cross-origin-isolation",
            category: "web-export",
            status: "pass",
            title: "Cross-origin isolation (COOP/COEP)",
            message: `Web preset enables ${flags.join(" and ")} — requires Cross-Origin-Opener-Policy: same-origin & Cross-Origin-Embedder-Policy: require-corp (served automatically by \`sceneshard preview\`).`,
          });
        }
      } else {
        checks.push({
          id: "web.cross-origin-isolation",
          category: "web-export",
          status: "pass",
          title: "Cross-origin isolation (COOP/COEP)",
          message:
            "Web preset has thread_support=false and extensions_support=false (runs without SharedArrayBuffer; `sceneshard preview` still enables COOP/COEP by default).",
        });
      }
    }
  }

  // Check exported build output presence
  const resolvedExportDir = loadedConfig?.web.exportDir ?? selectedWebPreset?.exportDir ?? null;
  if (resolvedExportDir) {
    const absExportDir = isAbsolute(resolvedExportDir)
      ? resolvedExportDir
      : resolve(cwd, resolvedExportDir);
    const buildSummary = summarizeWebExportDir(absExportDir);

    if (
      buildSummary.exists &&
      buildSummary.hasIndexHtml &&
      buildSummary.wasmFiles.length > 0 &&
      buildSummary.pckFiles.length > 0
    ) {
      checks.push({
        id: "web.export-artifacts",
        category: "web-export",
        status: "pass",
        title: "Exported Web build",
        message: `Found index.html, ${buildSummary.wasmFiles.length} .wasm file(s), and ${buildSummary.pckFiles.length} .pck file(s) in "${resolvedExportDir}".`,
      });
    } else if (buildSummary.exists && buildSummary.hasIndexHtml) {
      checks.push({
        id: "web.export-artifacts",
        category: "web-export",
        status: "warn",
        title: "Exported Web build",
        message: `Found index.html in "${resolvedExportDir}", but missing ${buildSummary.wasmFiles.length === 0 ? ".wasm" : ""}${buildSummary.wasmFiles.length === 0 && buildSummary.pckFiles.length === 0 ? " and " : ""}${buildSummary.pckFiles.length === 0 ? ".pck" : ""} artifacts.`,
        remediation: "Re-export your Godot 4 Web build into this directory before previewing.",
      });
    } else {
      checks.push({
        id: "web.export-artifacts",
        category: "web-export",
        status: "info",
        title: "Exported Web build",
        message: `No exported Web build found yet in "${resolvedExportDir}".`,
        remediation: `Export your Web preset${selectedWebPreset ? ` ("${selectedWebPreset.name}")` : ""} from Godot Editor or via \`godot --headless --export-release "${selectedWebPreset?.name ?? "Web"}"\`, then run \`sceneshard preview\`.`,
      });
    }
  }

  // 4. Local toolchain availability
  const toolchain = prober();

  checks.push({
    id: "toolchain.node",
    category: "toolchain",
    status: toolchain.node.supported ? "pass" : "fail",
    title: "Node.js",
    message: toolchain.node.supported
      ? `Node.js ${toolchain.node.version} detected.`
      : `Node.js ${toolchain.node.version} is below the minimum supported version (>= 22.15.0).`,
    ...(!toolchain.node.supported
      ? { remediation: "Upgrade to Node.js 22.15+ LTS or Node.js 24 LTS." }
      : {}),
  });

  if (toolchain.godot.found) {
    checks.push({
      id: "toolchain.godot",
      category: "toolchain",
      status: "pass",
      title: "Godot binary",
      message: `Found \`${toolchain.godot.command}\` (${toolchain.godot.version}).`,
    });
  } else {
    checks.push({
      id: "toolchain.godot",
      category: "toolchain",
      status: "warn",
      title: "Godot binary",
      message: "No `godot` or `godot4` binary found on PATH.",
      remediation:
        "Install Godot 4.x and add `godot` / `godot4` to your PATH (or set `SCENESHARD_GODOT_BIN=/path/to/godot`). Optional if you export via the desktop editor and only run `sceneshard preview`.",
    });
  }

  if (toolchain.webTemplates.hasWebTemplates) {
    checks.push({
      id: "toolchain.web-templates",
      category: "toolchain",
      status: "pass",
      title: "Godot Web export templates",
      message: `Found Web export templates for: ${toolchain.webTemplates.matchedVersions.join(", ")}.`,
    });
  } else {
    checks.push({
      id: "toolchain.web-templates",
      category: "toolchain",
      status: "warn",
      title: "Godot Web export templates",
      message:
        "No Godot Web export templates (web_*_release.zip) detected in standard template directories.",
      remediation:
        "Run `sceneshard templates install` to fetch Web-only export templates via HTTP Range, install via Godot Editor (Editor -> Manage Export Templates), or set `SCENESHARD_GODOT_TEMPLATES_DIR`.",
    });
  }

  const cfFound = toolchain.cloudflare.cf.found;
  const wranglerFound = toolchain.cloudflare.wrangler.found;
  if (cfFound || wranglerFound) {
    const detected: string[] = [];
    if (cfFound) {
      detected.push(`cf (${toolchain.cloudflare.cf.version ?? "installed"})`);
    }
    if (wranglerFound) {
      detected.push(`wrangler (${toolchain.cloudflare.wrangler.version ?? "installed"})`);
    }
    checks.push({
      id: "toolchain.cloudflare",
      category: "toolchain",
      status: "pass",
      title: "Cloudflare CLI (cf / wrangler)",
      message: `Detected ${detected.join(", ")}.`,
    });
  } else {
    checks.push({
      id: "toolchain.cloudflare",
      category: "toolchain",
      status: "info",
      title: "Cloudflare CLI (cf / wrangler)",
      message: "Neither `cf` nor `wrangler` CLI detected on PATH.",
      remediation:
        "Optional — not required for local `sceneshard preview` or SceneShard Cloud hosting (only needed if you also deploy static Godot exports to Cloudflare Pages or Workers yourself).",
    });
  }

  const summary: DoctorSummary = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
    info: checks.filter((c) => c.status === "info").length,
  };

  return {
    ok: summary.fail === 0,
    cwd,
    checks,
    summary,
  };
}

const STATUS_BADGE: Record<CheckStatus, string> = {
  pass: "[PASS]",
  warn: "[WARN]",
  fail: "[FAIL]",
  info: "[INFO]",
};

const CATEGORY_LABEL: Record<CheckCategory, string> = {
  project: "Godot Project",
  config: "SceneShard Config",
  "web-export": "Godot 4 Web Export",
  toolchain: "Local Toolchain",
};

/**
 * Formats a `DoctorReport` for human-readable terminal display.
 */
export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [`SceneShard Doctor (${report.cwd})`, ""];
  const categories: CheckCategory[] = ["project", "config", "web-export", "toolchain"];

  for (const category of categories) {
    const items = report.checks.filter((check) => check.category === category);
    if (items.length === 0) {
      continue;
    }
    lines.push(`${CATEGORY_LABEL[category]}:`);
    for (const check of items) {
      lines.push(`  ${STATUS_BADGE[check.status]} ${check.title}: ${check.message}`);
      if (check.remediation) {
        lines.push(`         Hint: ${check.remediation}`);
      }
    }
    lines.push("");
  }

  lines.push(
    `Summary: ${report.summary.pass} passed, ${report.summary.warn} warning(s), ${report.summary.fail} failed, ${report.summary.info} info.`,
  );

  return lines.join("\n");
}
