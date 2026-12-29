import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, resolve } from "node:path";
import { styleText } from "node:util";
import { loadConfig, resolveProjectAndConfigPaths } from "../config/loader.js";
import type { SceneShardConfig } from "../config/schema.js";
import {
  evaluateExportDirGitIgnore,
  evaluateGitIgnore,
  findGitWorktreeRoot,
} from "../git/gitignore.js";
import {
  findUncoveredDevTestDirs,
  type GodotExportPreset,
  readExportPresets,
  requiresCrossOriginIsolation,
  selectWebPreset,
} from "../godot/export-presets.js";
import { readProjectGodot } from "../godot/project.js";
import {
  type GodotWebTemplateDir,
  type ParsedGodotVersion,
  parseGodotVersion,
  probeLocalToolchain,
  type ToolchainProber,
  type WebTemplatesProbeResult,
} from "../toolchain/probe.js";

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
  /** Project directory to inspect (defaults to `dirname(configFile)` when `configFile` is set, otherwise `process.cwd()`). */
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

function formatShellArg(value: string): string {
  if (/[\s"'`$\\&|;<>()]/.test(value)) {
    return `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
  }
  return value;
}

function resolveTemplateEntries(webTemplates: WebTemplatesProbeResult): GodotWebTemplateDir[] {
  if (webTemplates.templates) {
    return webTemplates.templates;
  }
  return webTemplates.matchedVersions.map((version) => ({
    version,
    path: webTemplates.templatesDir ? join(webTemplates.templatesDir, version) : "",
    isStandardDir: true,
  }));
}

function formatTemplateEntry(entry: GodotWebTemplateDir): string {
  return entry.path ? `${entry.version} (${entry.path})` : entry.version;
}

function suggestedInstallVersionFlag(parsed: ParsedGodotVersion): string {
  if (
    parsed.status &&
    !parsed.templateVersion?.endsWith(".mono") &&
    (parsed.status === "stable" || /^(?:alpha|beta|rc|dev)\d+$/i.test(parsed.status))
  ) {
    const versionNum =
      parsed.patch !== null ? `${parsed.major}.${parsed.minor}.${parsed.patch}` : parsed.majorMinor;
    return ` --version ${versionNum}-${parsed.status}`;
  }
  return "";
}

function suggestedProjectInstallVersionFlag(target: ParsedGodotVersion): string {
  const versionNum =
    target.patch !== null ? `${target.major}.${target.minor}.${target.patch}` : target.majorMinor;
  return ` --version ${versionNum}-stable`;
}

function compareMajorMinor(a: ParsedGodotVersion, b: ParsedGodotVersion): number {
  return a.major !== b.major ? a.major - b.major : a.minor - b.minor;
}

/**
 * Runs SceneShard project, Web export preset, and local toolchain diagnostics.
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const { projectDir: cwd, resolvedConfigFile } = resolveProjectAndConfigPaths({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.configFile !== undefined ? { configFile: options.configFile } : {}),
  });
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
      remediation:
        "Run `sceneshard doctor` from your Godot 4 project root, pass `--dir <path>`, or pass `--config <path/to/sceneshard.config.ts>`.",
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
    const configResult = await loadConfig(cwd, resolvedConfigFile);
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

      const uncoveredDevTestDirs = findUncoveredDevTestDirs(cwd, selectedWebPreset.excludeFilters);
      if (uncoveredDevTestDirs.length > 0) {
        const suggestedFilters = uncoveredDevTestDirs.map((dir) => `${dir}*`).join(", ");
        checks.push({
          id: "web.exclude-filter",
          category: "web-export",
          status: "info",
          title: "Dev/test directory export filter",
          message: `Found dev/test ${uncoveredDevTestDirs.length === 1 ? "directory" : "directories"} (${uncoveredDevTestDirs.join(", ")}) not covered by exclude_filter in Web preset "${selectedWebPreset.name}".`,
          remediation: `Optional — if not needed at runtime, add "${suggestedFilters}" to exclude_filter in export_presets.cfg (Project -> Export -> "${selectedWebPreset.name}" -> Resources) so test assets are not packed into .pck builds.`,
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
      const presetLabel = selectedWebPreset?.name ?? loadedConfig?.web.preset ?? "Web";
      checks.push({
        id: "web.export-artifacts",
        category: "web-export",
        status: "info",
        title: "Exported Web build",
        message: `No exported Web build found yet in "${resolvedExportDir}".`,
        remediation: `Export your Web preset${selectedWebPreset ? ` ("${selectedWebPreset.name}")` : ""} from Godot Editor or via \`mkdir -p ${formatShellArg(resolvedExportDir)} && godot --headless --export-release "${presetLabel}"\`, then run \`sceneshard preview\`.`,
      });
    }
  }

  // Git worktree .gitignore hygiene checks (walking up to repo root for subdirectory support)
  const gitRoot = findGitWorktreeRoot(cwd);
  if (gitRoot) {
    if (resolvedExportDir) {
      const absExportDir = isAbsolute(resolvedExportDir)
        ? resolvedExportDir
        : resolve(cwd, resolvedExportDir);
      const exportIgnore = evaluateExportDirGitIgnore(gitRoot, absExportDir);
      if (exportIgnore.insideWorktree) {
        if (exportIgnore.ignored) {
          checks.push({
            id: "web.gitignore-export-dir",
            category: "web-export",
            status: "pass",
            title: "Web export .gitignore",
            message: `Export directory "${resolvedExportDir}" is ignored by .gitignore.`,
          });
        } else {
          const suggestedEntry = exportIgnore.worktreeRelativePath
            ? `/${exportIgnore.worktreeRelativePath}/`
            : `/${resolvedExportDir.replace(/^\/+|\/+$/g, "")}/`;
          checks.push({
            id: "web.gitignore-export-dir",
            category: "web-export",
            status: "warn",
            title: "Web export .gitignore",
            message: `Export directory "${resolvedExportDir}" is not ignored by .gitignore (risks committing large .wasm/.pck binaries).`,
            remediation: `Add "${suggestedEntry}" to .gitignore in ${gitRoot} so exported Web binaries are not committed to Git.`,
          });
        }
      }
    }

    const presetsIgnore = evaluateGitIgnore(gitRoot, join(cwd, "export_presets.cfg"), {
      isDirectory: false,
    });
    if (presetsIgnore.insideWorktree && presetsIgnore.ignored) {
      checks.push({
        id: "web.gitignore-export-presets",
        category: "web-export",
        status: "info",
        title: "export_presets.cfg .gitignore",
        message: "export_presets.cfg is ignored by .gitignore.",
        remediation:
          "Headless CI exports require a committed Web preset in export_presets.cfg, whereas gitignoring export_presets.cfg prevents accidentally committing platform signing secrets. If you use headless CI exports, commit export_presets.cfg without embedded signing keys/passwords (pass secrets via environment variables instead).",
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

  const parsedGodotBinary =
    toolchain.godot.found && toolchain.godot.version
      ? parseGodotVersion(toolchain.godot.version)
      : null;

  const projectParsed =
    project?.isGodot4 && project.godotVersion ? parseGodotVersion(project.godotVersion) : null;
  const configGodotVersion = loadedConfig?.web.godotVersion;
  const configParsed = configGodotVersion?.startsWith("4.")
    ? parseGodotVersion(configGodotVersion)
    : null;
  const projectTargetVersion = projectParsed ?? configParsed;

  const driftedTargets: string[] = [];
  const driftedFileNames: string[] = [];
  const driftedTargetVersions: ParsedGodotVersion[] = [];

  if (toolchain.godot.found) {
    if (
      parsedGodotBinary &&
      projectParsed &&
      projectParsed.majorMinor !== parsedGodotBinary.majorMinor
    ) {
      driftedTargets.push(`project.godot ("${project?.godotVersion}")`);
      driftedFileNames.push("project.godot");
      driftedTargetVersions.push(projectParsed);
    }

    if (
      parsedGodotBinary &&
      configParsed &&
      configParsed.majorMinor !== parsedGodotBinary.majorMinor
    ) {
      driftedTargets.push(`sceneshard.config.ts web.godotVersion ("${configGodotVersion}")`);
      driftedFileNames.push("sceneshard.config.ts");
      if (!driftedTargetVersions.some((v) => v.majorMinor === configParsed.majorMinor)) {
        driftedTargetVersions.push(configParsed);
      }
    }

    if (parsedGodotBinary && driftedTargets.length > 0) {
      const expectedMinorLabel = driftedTargetVersions.map((v) => `${v.majorMinor}.x`).join(" / ");
      const isNewerGodot4Binary =
        parsedGodotBinary.major === 4 &&
        driftedTargetVersions.every((target) => compareMajorMinor(parsedGodotBinary, target) > 0);
      const upgradeNote = isNewerGodot4Binary
        ? `, or update ${driftedFileNames.join(" / ")} if upgrading to Godot ${parsedGodotBinary.majorMinor}`
        : "";
      checks.push({
        id: "toolchain.godot",
        category: "toolchain",
        status: "warn",
        title: "Godot binary",
        message: `Found \`${toolchain.godot.command}\` (${toolchain.godot.version}), whose minor version (${parsedGodotBinary.majorMinor}) differs from ${driftedTargets.join(" and ")}.`,
        remediation: `Use a Godot ${expectedMinorLabel} binary (or set \`SCENESHARD_GODOT_BIN=/path/to/godot\`)${upgradeNote}.`,
      });
    } else {
      checks.push({
        id: "toolchain.godot",
        category: "toolchain",
        status: "pass",
        title: "Godot binary",
        message: `Found \`${toolchain.godot.command}\` (${toolchain.godot.version}).`,
      });
    }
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

  const hasBinaryMinorDrift = parsedGodotBinary !== null && driftedTargetVersions.length > 0;
  const anchorTarget = projectTargetVersion ?? driftedTargetVersions[0] ?? null;

  const templateEntries = resolveTemplateEntries(toolchain.webTemplates);
  if (toolchain.webTemplates.hasWebTemplates && templateEntries.length > 0) {
    const formattedTemplates = templateEntries.map(formatTemplateEntry).join(", ");
    const expectedTemplateVersion = parsedGodotBinary?.templateVersion ?? null;

    if (hasBinaryMinorDrift && anchorTarget) {
      const relevantMatches = templateEntries.filter((entry) => {
        const entryMinor = parseGodotVersion(entry.version)?.majorMinor;
        const matchesProject =
          entryMinor !== undefined &&
          (entryMinor === anchorTarget.majorMinor ||
            driftedTargetVersions.some((v) => v.majorMinor === entryMinor));
        const matchesBinary =
          expectedTemplateVersion !== null && entry.version === expectedTemplateVersion;
        return matchesProject || matchesBinary;
      });
      const hasStandardRelevantMatch = relevantMatches.some(
        (entry) => entry.isStandardDir !== false,
      );
      const projectVersionFlag = suggestedProjectInstallVersionFlag(anchorTarget);

      if (hasStandardRelevantMatch) {
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "pass",
          title: "Godot Web export templates",
          message: `Found Web export templates for: ${formattedTemplates}.`,
        });
      } else if (relevantMatches.length > 0) {
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "warn",
          title: "Godot Web export templates",
          message: `Found Godot ${anchorTarget.majorMinor} Web export templates only in custom SCENESHARD_GODOT_TEMPLATES_DIR (${formattedTemplates}); Godot itself only reads the standard OS export_templates directory.`,
          remediation: `Unset \`SCENESHARD_GODOT_TEMPLATES_DIR\` and run \`sceneshard templates install${projectVersionFlag}\` (or install via Godot Editor -> Manage Export Templates) so Godot can locate templates in the standard OS export_templates directory.`,
        });
      } else {
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "warn",
          title: "Godot Web export templates",
          message: `No Web export templates matching project target Godot ${anchorTarget.majorMinor} found (installed: ${formattedTemplates}).`,
          remediation: `Run \`sceneshard templates install${projectVersionFlag}\` (or Godot Editor -> Manage Export Templates) to install Godot ${anchorTarget.majorMinor} Web export templates into the standard OS export_templates directory.`,
        });
      }
    } else if (expectedTemplateVersion) {
      const exactMatches = templateEntries.filter(
        (entry) => entry.version === expectedTemplateVersion,
      );
      const hasStandardMatch = exactMatches.some((entry) => entry.isStandardDir !== false);

      if (hasStandardMatch) {
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "pass",
          title: "Godot Web export templates",
          message: `Found Web export templates for: ${formattedTemplates}.`,
        });
      } else if (exactMatches.length > 0) {
        const versionFlag = parsedGodotBinary ? suggestedInstallVersionFlag(parsedGodotBinary) : "";
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "warn",
          title: "Godot Web export templates",
          message: `Found "${expectedTemplateVersion}" Web export templates only in custom SCENESHARD_GODOT_TEMPLATES_DIR (${formattedTemplates}); Godot itself only reads the standard OS export_templates directory.`,
          remediation: `Unset \`SCENESHARD_GODOT_TEMPLATES_DIR\` and run \`sceneshard templates install${versionFlag || " --version <tag>"}\` (or install via Godot Editor -> Manage Export Templates) so Godot can locate "${expectedTemplateVersion}" in the standard OS export_templates directory.`,
        });
      } else {
        const versionFlag = parsedGodotBinary ? suggestedInstallVersionFlag(parsedGodotBinary) : "";
        const installHint = versionFlag
          ? `Run \`sceneshard templates install${versionFlag}\` (or Godot Editor -> Manage Export Templates) to install "${expectedTemplateVersion}" templates`
          : `Install "${expectedTemplateVersion}" Web export templates into the standard OS export_templates directory (via Godot Editor -> Manage Export Templates, or \`sceneshard templates install --version <tag>\` for an official release)`;
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "warn",
          title: "Godot Web export templates",
          message: `Godot binary (${toolchain.godot.version}) requires "${expectedTemplateVersion}" export templates, but found: ${formattedTemplates}.`,
          remediation: `${installHint}, or set \`SCENESHARD_GODOT_BIN\` to a Godot binary matching an installed template version.`,
        });
      }
    } else {
      const hasAnyStandard = templateEntries.some((entry) => entry.isStandardDir !== false);
      if (hasAnyStandard) {
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "pass",
          title: "Godot Web export templates",
          message: `Found Web export templates for: ${formattedTemplates}.`,
        });
      } else {
        checks.push({
          id: "toolchain.web-templates",
          category: "toolchain",
          status: "warn",
          title: "Godot Web export templates",
          message: `Found Web export templates only in custom SCENESHARD_GODOT_TEMPLATES_DIR (${formattedTemplates}); Godot itself only reads the standard OS export_templates directory.`,
          remediation:
            "Install templates into the standard OS export_templates directory (unset `SCENESHARD_GODOT_TEMPLATES_DIR` and run `sceneshard templates install`, or use Godot Editor -> Manage Export Templates).",
        });
      }
    }
  } else {
    const versionFlag =
      hasBinaryMinorDrift && anchorTarget
        ? suggestedProjectInstallVersionFlag(anchorTarget)
        : parsedGodotBinary
          ? suggestedInstallVersionFlag(parsedGodotBinary)
          : "";
    checks.push({
      id: "toolchain.web-templates",
      category: "toolchain",
      status: "warn",
      title: "Godot Web export templates",
      message:
        "No Godot Web export templates (web_release.zip / web_nothreads_release.zip) detected in standard template directories.",
      remediation: `Run \`sceneshard templates install${versionFlag}\` to fetch Web-only export templates via HTTP Range or install via Godot Editor (Editor -> Manage Export Templates). Note: Godot reads the standard OS export_templates directory directly (\`SCENESHARD_GODOT_TEMPLATES_DIR\` is reserved for custom CLI template installs and SceneShard tooling).`,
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

const STATUS_STYLE: Record<CheckStatus, Parameters<typeof styleText>[0]> = {
  pass: ["bold", "green"],
  warn: ["bold", "yellow"],
  fail: ["bold", "red"],
  info: ["bold", "cyan"],
};

const CATEGORY_LABEL: Record<CheckCategory, string> = {
  project: "Godot Project",
  config: "SceneShard Config",
  "web-export": "Godot 4 Web Export",
  toolchain: "Local Toolchain",
};

export interface FormatDoctorReportOptions {
  /**
   * Style `[PASS]` / `[WARN]` / `[FAIL]` / `[INFO]` badges with ANSI bold and color codes.
   * Defaults to `false` for programmatic callers; enabled automatically by the CLI on interactive TTYs.
   */
  color?: boolean;
}

/**
 * Determines whether ANSI colors should be emitted for an output stream and environment,
 * honoring `NO_COLOR`, `NODE_DISABLE_COLORS`, `FORCE_COLOR`, `TERM=dumb`, and `stream.isTTY`.
 */
export function shouldColorizeOutput(
  stream: { isTTY?: boolean } | undefined = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (
    (env.NO_COLOR !== undefined && env.NO_COLOR !== "") ||
    (env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== "")
  ) {
    return false;
  }
  if (env.FORCE_COLOR !== undefined) {
    return env.FORCE_COLOR !== "0" && env.FORCE_COLOR.toLowerCase() !== "false";
  }
  if (env.TERM === "dumb") {
    return false;
  }
  return Boolean(stream?.isTTY);
}

/**
 * Formats a `DoctorReport` for human-readable terminal display.
 */
export function formatDoctorReport(
  report: DoctorReport,
  options: FormatDoctorReportOptions = {},
): string {
  const useColor = options.color ?? false;
  const lines: string[] = [`SceneShard Doctor (${report.cwd})`, ""];
  const categories: CheckCategory[] = ["project", "config", "web-export", "toolchain"];

  for (const category of categories) {
    const items = report.checks.filter((check) => check.category === category);
    if (items.length === 0) {
      continue;
    }
    lines.push(`${CATEGORY_LABEL[category]}:`);
    for (const check of items) {
      const rawBadge = STATUS_BADGE[check.status];
      const badge = useColor
        ? styleText(STATUS_STYLE[check.status], rawBadge, { validateStream: false })
        : rawBadge;
      lines.push(`  ${badge} ${check.title}: ${check.message}`);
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
