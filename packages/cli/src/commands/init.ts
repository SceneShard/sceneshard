import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type HostingMode,
  type SceneShardConfig,
  slugifyProjectName,
  validateConfig,
} from "../config/schema.js";
import { readExportPresets, selectWebPreset } from "../godot/export-presets.js";
import { readProjectGodot } from "../godot/project.js";

export interface InitOptions {
  /** Project root directory (defaults to `process.cwd()`). */
  cwd?: string;
  /** Overwrite an existing `sceneshard.config.ts` if present. */
  force?: boolean;
  /** Override detected hosting mode (`"hosted"` or `"byoc"`). */
  hosting?: HostingMode;
  /** Override detected Web export preset name. */
  preset?: string;
  /** Override detected Web export directory. */
  exportDir?: string;
}

export interface InitResult {
  configPath: string;
  config: SceneShardConfig;
  detected: {
    projectName: string;
    godotVersion: string | null;
    isGodot4: boolean;
    hasExportPresets: boolean;
    webPresetName: string | null;
    webExportDirFromPreset: string | null;
  };
  warnings: string[];
}

/**
 * Formats a `SceneShardConfig` into a clean, commented `sceneshard.config.ts` source string.
 */
export function renderConfigTemplate(config: SceneShardConfig): string {
  const lines: string[] = [
    'import { defineConfig } from "sceneshard";',
    "",
    "export default defineConfig({",
    "  project: {",
    `    name: ${JSON.stringify(config.project.name)},`,
  ];

  if (config.project.slug) {
    lines.push(`    slug: ${JSON.stringify(config.project.slug)},`);
  }

  lines.push("  },", "  web: {");

  if (config.web.preset) {
    lines.push(`    preset: ${JSON.stringify(config.web.preset)},`);
  }

  lines.push(`    exportDir: ${JSON.stringify(config.web.exportDir)},`);

  if (config.web.godotVersion) {
    lines.push(`    godotVersion: ${JSON.stringify(config.web.godotVersion)},`);
  }

  lines.push("  },");

  if (config.hosting) {
    lines.push("  hosting: {", `    mode: ${JSON.stringify(config.hosting.mode)},`);
    if (config.hosting.domain) {
      lines.push(`    domain: ${JSON.stringify(config.hosting.domain)},`);
    }
    if (config.hosting.accountId) {
      lines.push(`    accountId: ${JSON.stringify(config.hosting.accountId)},`);
    }
    lines.push("  },");
  }

  if (config.preview) {
    lines.push("  preview: {");
    if (config.preview.host !== undefined) {
      lines.push(`    host: ${JSON.stringify(config.preview.host)},`);
    }
    if (config.preview.port !== undefined) {
      lines.push(`    port: ${config.preview.port},`);
    }
    if (config.preview.coopCoep !== undefined) {
      lines.push(`    coopCoep: ${config.preview.coopCoep},`);
    }
    lines.push("  },");
  }

  lines.push("});", "");
  return lines.join("\n");
}

/**
 * Detects `project.godot` and `export_presets.cfg`, then scaffolds `sceneshard.config.ts`.
 */
export function runInit(options: InitOptions = {}): InitResult {
  const cwd = resolve(options.cwd ?? process.cwd());
  const configPath = join(cwd, "sceneshard.config.ts");

  if (existsSync(configPath) && !options.force) {
    throw new Error(
      `sceneshard.config.ts already exists at ${configPath}. Pass --force to overwrite it.`,
    );
  }

  const project = readProjectGodot(cwd);
  if (!project) {
    throw new Error(
      `No project.godot found in ${cwd}. Run \`sceneshard init\` inside a Godot 4 project root or pass --dir <path>.`,
    );
  }

  const warnings: string[] = [];

  if (!project.isGodot4) {
    warnings.push(
      `Detected non-Godot-4 project (config_version=${project.configVersion ?? "unknown"}). SceneShard targets Godot 4.x Web exports.`,
    );
  }

  const projectName = project.name?.trim() || "Godot Project";
  if (!project.name) {
    warnings.push(
      'No [application] config/name found in project.godot; defaulted to "Godot Project".',
    );
  }

  const exportPresets = readExportPresets(cwd);
  const webPreset = exportPresets ? selectWebPreset(exportPresets, options.preset) : null;

  if (!exportPresets) {
    warnings.push(
      'No export_presets.cfg found. Defaulted web.exportDir to "build/web". Create a Web preset in Godot (Project -> Export -> Add... -> Web) when ready.',
    );
  } else if (!webPreset) {
    warnings.push(
      'export_presets.cfg has no Web export preset. Defaulted web.exportDir to "build/web". Add a Web preset in Godot (Project -> Export -> Add... -> Web).',
    );
  } else if (!webPreset.exportDir && !options.exportDir) {
    warnings.push(
      `Web export preset "${webPreset.name}" has an empty export_path. Defaulted web.exportDir to "build/web".`,
    );
  }

  const presetName = options.preset ?? webPreset?.name ?? "Web";
  const exportDir = options.exportDir ?? webPreset?.exportDir ?? "build/web";
  const hostingMode: HostingMode = options.hosting ?? "hosted";

  const config: SceneShardConfig = {
    project: {
      name: projectName,
      slug: slugifyProjectName(projectName),
    },
    web: {
      preset: presetName,
      exportDir,
      ...(project.godotVersion ? { godotVersion: project.godotVersion } : {}),
    },
    hosting: {
      mode: hostingMode,
    },
    preview: {
      host: "127.0.0.1",
      port: 8080,
      coopCoep: true,
    },
  };

  const validation = validateConfig(config);
  if (!validation.valid) {
    const details = validation.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => `${issue.path}: ${issue.message}`)
      .join("; ");
    throw new Error(`Generated configuration failed validation: ${details}`);
  }

  const content = renderConfigTemplate(config);
  writeFileSync(configPath, content, "utf8");

  return {
    configPath,
    config,
    detected: {
      projectName,
      godotVersion: project.godotVersion,
      isGodot4: project.isGodot4,
      hasExportPresets: exportPresets !== null,
      webPresetName: webPreset?.name ?? null,
      webExportDirFromPreset: webPreset?.exportDir ?? null,
    },
    warnings,
  };
}

/**
 * Formats an `InitResult` for human-readable CLI stdout.
 */
export function formatInitReport(result: InitResult): string {
  const lines: string[] = [
    `Created ${result.configPath}`,
    "",
    "Detected project settings:",
    `  Project:       ${result.config.project.name} (${result.config.project.slug ?? ""})`,
    `  Godot version: ${result.detected.godotVersion ?? "not specified"}`,
    `  Web preset:    ${result.config.web.preset ?? "Web"}${result.detected.webPresetName ? " (from export_presets.cfg)" : " (default)"}`,
    `  Export dir:    ${result.config.web.exportDir}${result.detected.webExportDirFromPreset ? " (from export_presets.cfg)" : " (default)"}`,
    `  Hosting mode:  ${result.config.hosting?.mode ?? "hosted"}`,
  ];

  if (result.warnings.length > 0) {
    lines.push("", "Notes:");
    for (const warning of result.warnings) {
      lines.push(`  - ${warning}`);
    }
  }

  lines.push(
    "",
    "Next steps:",
    "  1. Run `sceneshard doctor` to verify export presets and local toolchain.",
    "  2. Export your Godot 4 Web build and run `sceneshard preview` to test with COOP/COEP headers.",
  );

  return lines.join("\n");
}
