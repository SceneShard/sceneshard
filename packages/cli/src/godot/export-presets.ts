import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { type GodotValue, parseGodotIni } from "./ini.js";

/**
 * Well-known Godot development, testing, and benchmark directories that typically should not be
 * packed into production `.pck` Web builds unless intentionally required at runtime.
 */
export const WELL_KNOWN_DEV_TEST_DIRS = [
  "tests",
  "test",
  "addons/gut",
  "addons/gdUnit4",
  "benchmarks",
] as const;

export interface GodotWebOptions {
  /** `variant/thread_support` (requires COOP/COEP `SharedArrayBuffer` when `true`). */
  threadSupport: boolean;
  /** `variant/extensions_support` (GDExtension on Web requires COOP/COEP when `true`). */
  extensionsSupport: boolean;
  /** `progressive_web_app/enabled`. */
  pwaEnabled: boolean;
}

export interface GodotExportPreset {
  /** Numeric index from `[preset.N]`. */
  index: number;
  /** Preset name (e.g. `"Web"`). */
  name: string;
  /** Target platform string (e.g. `"Web"`, `"Linux"`, `"Windows Desktop"`). */
  platform: string;
  /** Whether the preset is marked runnable in the Godot Editor. */
  runnable: boolean;
  /** Raw `export_path` value (e.g. `"build/web/index.html"` or `""`). */
  exportPath: string;
  /** Derived export directory from `export_path`, or `null` if `export_path` is empty. */
  exportDir: string | null;
  /** Raw `exclude_filter` string from `[preset.N]` (comma-separated glob patterns). */
  excludeFilter: string;
  /** Trimmed non-empty patterns parsed from `exclude_filter`. */
  excludeFilters: string[];
  /** Raw `[preset.N.options]` entries. */
  options: Record<string, GodotValue>;
  /** Parsed Web-specific options (populated for `platform === "Web"` presets). */
  webOptions?: GodotWebOptions;
}

export interface ParsedExportPresets {
  /** Absolute path to `export_presets.cfg` when loaded from disk. */
  path?: string;
  /** All parsed export presets ordered by preset index. */
  presets: GodotExportPreset[];
  /** Subset of presets targeting the Godot Web platform (`platform === "Web"`). */
  webPresets: GodotExportPreset[];
}

const PRESET_SECTION_PATTERN = /^preset\.(\d+)$/;
const PRESET_OPTIONS_PATTERN = /^preset\.(\d+)\.options$/;

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Converts a Godot `export_path` (such as `"build/web/index.html"` or `"./dist/game.html"`)
 * into its containing directory path (such as `"build/web"` or `"."`).
 * Returns `null` if `export_path` is empty or whitespace-only.
 */
export function resolveExportDirFromPath(exportPath: string): string | null {
  const trimmed = exportPath.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // Normalize Windows-style backslashes inside export_presets.cfg for cross-platform consistency
  const normalized = trimmed.replaceAll("\\", "/");
  const ext = extname(normalized).toLowerCase();

  if (ext === ".html" || ext === ".htm") {
    const dir = dirname(normalized);
    return dir === "" ? "." : dir;
  }

  return normalized.replace(/\/+$/, "") || ".";
}

/**
 * Parses the contents of a Godot `export_presets.cfg` file.
 */
export function parseExportPresets(content: string, filePath?: string): ParsedExportPresets {
  const doc = parseGodotIni(content);
  const presetMap = new Map<number, Record<string, GodotValue>>();
  const optionsMap = new Map<number, Record<string, GodotValue>>();

  for (const [sectionName, values] of Object.entries(doc.sections)) {
    const presetMatch = PRESET_SECTION_PATTERN.exec(sectionName);
    if (presetMatch?.[1] !== undefined) {
      presetMap.set(Number(presetMatch[1]), values);
      continue;
    }

    const optionsMatch = PRESET_OPTIONS_PATTERN.exec(sectionName);
    if (optionsMatch?.[1] !== undefined) {
      optionsMap.set(Number(optionsMatch[1]), values);
    }
  }

  const indices = [...presetMap.keys()].sort((a, b) => a - b);
  const presets: GodotExportPreset[] = indices.map((index) => {
    const presetData = presetMap.get(index) ?? {};
    const options = optionsMap.get(index) ?? {};
    const name = asString(presetData.name, `Preset ${index}`);
    const platform = asString(presetData.platform, "");
    const runnable = asBoolean(presetData.runnable, false);
    const exportPath = asString(presetData.export_path, "");
    const exportDir = resolveExportDirFromPath(exportPath);
    const excludeFilter = asString(presetData.exclude_filter, "");
    const excludeFilters = parseExcludeFilters(excludeFilter);

    const isWeb = platform.toLowerCase() === "web";
    const webOptions: GodotWebOptions | undefined = isWeb
      ? {
          threadSupport: asBoolean(options["variant/thread_support"], false),
          extensionsSupport: asBoolean(options["variant/extensions_support"], false),
          pwaEnabled: asBoolean(options["progressive_web_app/enabled"], false),
        }
      : undefined;

    return {
      index,
      name,
      platform,
      runnable,
      exportPath,
      exportDir,
      excludeFilter,
      excludeFilters,
      options,
      ...(webOptions ? { webOptions } : {}),
    };
  });

  const webPresets = presets.filter((preset) => preset.platform.toLowerCase() === "web");

  return {
    ...(filePath ? { path: filePath } : {}),
    presets,
    webPresets,
  };
}

/**
 * Reads and parses `export_presets.cfg` inside `projectDir`, or returns `null` if not found.
 */
export function readExportPresets(projectDir: string): ParsedExportPresets | null {
  const presetsFile = join(projectDir, "export_presets.cfg");
  if (!existsSync(presetsFile)) {
    return null;
  }
  const content = readFileSync(presetsFile, "utf8");
  return parseExportPresets(content, presetsFile);
}

/**
 * Selects the best matching Web export preset:
 * 1. Exact name match (when `preferredName` is provided).
 * 2. First runnable Web preset.
 * 3. Web preset named `"Web"` (case-insensitive).
 * 4. First Web preset in file order.
 */
export function selectWebPreset(
  parsed: ParsedExportPresets,
  preferredName?: string,
): GodotExportPreset | null {
  if (preferredName) {
    const exact = parsed.webPresets.find((preset) => preset.name === preferredName);
    if (exact) {
      return exact;
    }
  }

  const runnable = parsed.webPresets.find((preset) => preset.runnable);
  if (runnable) {
    return runnable;
  }

  const namedWeb = parsed.webPresets.find((preset) => preset.name.toLowerCase() === "web");
  if (namedWeb) {
    return namedWeb;
  }

  return parsed.webPresets[0] ?? null;
}

/**
 * Returns whether a Web export preset requires cross-origin isolation (COOP/COEP headers)
 * for `SharedArrayBuffer` / WebAssembly threads or GDExtension support.
 */
export function requiresCrossOriginIsolation(preset: GodotExportPreset): boolean {
  return Boolean(preset.webOptions?.threadSupport || preset.webOptions?.extensionsSupport);
}

/**
 * Splits a Godot `exclude_filter` comma-separated string into trimmed non-empty glob entries.
 */
export function parseExcludeFilters(rawExcludeFilter: string): string[] {
  return rawExcludeFilter
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function compileGodotWildcard(pattern: string): RegExp {
  let expr = "^";
  for (const ch of pattern) {
    if (ch === "*") {
      expr += ".*";
    } else if (ch === "?") {
      expr += ".";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      expr += `\\${ch}`;
    } else {
      expr += ch;
    }
  }
  expr += "$";
  return new RegExp(expr, "i");
}

/**
 * Returns whether a project-relative directory (such as `"tests"` or `"addons/gut"`) is
 * covered by at least one glob pattern in a Godot preset's `exclude_filter`.
 */
export function isDirCoveredByExcludeFilters(
  dirRelPath: string,
  excludeFilters: readonly string[],
): boolean {
  const dirClean = dirRelPath.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (dirClean.length === 0) {
    return false;
  }

  const probeDirect = `${dirClean}/__sceneshard_probe__.gd`;
  const probeNested = `${dirClean}/nested/__sceneshard_probe__.tscn`;

  for (const rawFilter of excludeFilters) {
    let normalized = rawFilter.trim().replaceAll("\\", "/");
    if (normalized.toLowerCase().startsWith("res://")) {
      normalized = normalized.slice(6);
    }
    normalized = normalized.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
    if (normalized.length === 0) {
      continue;
    }

    const withoutTrailingSlash = normalized.replace(/\/+$/, "");
    const lowerClean = dirClean.toLowerCase();
    const lowerFilter = withoutTrailingSlash.toLowerCase();
    if (
      lowerFilter === lowerClean ||
      (normalized.endsWith("/") && lowerClean.startsWith(`${lowerFilter}/`))
    ) {
      return true;
    }

    const regex = compileGodotWildcard(normalized);
    if (regex.test(probeDirect) && regex.test(probeNested)) {
      return true;
    }
  }

  return false;
}

/**
 * Inspects `projectDir` for well-known dev/test directories (`tests/`, `test/`, `addons/gut/`,
 * `addons/gdUnit4/`, `benchmarks/`) that exist on disk, do not contain `.gdignore`, and are
 * not covered by `excludeFilters`. Returns matching directory labels with trailing `/`
 * (e.g. `["tests/", "addons/gut/"]`).
 */
export function findUncoveredDevTestDirs(
  projectDir: string,
  excludeFilters: readonly string[],
): string[] {
  const uncovered: string[] = [];

  for (const relDir of WELL_KNOWN_DEV_TEST_DIRS) {
    const absDir = join(projectDir, ...relDir.split("/"));
    if (!existsSync(absDir)) {
      continue;
    }
    try {
      if (!statSync(absDir).isDirectory()) {
        continue;
      }
      // Directories with a `.gdignore` file are already excluded by Godot from imports and exports.
      if (existsSync(join(absDir, ".gdignore"))) {
        continue;
      }
    } catch {
      continue;
    }

    if (!isDirCoveredByExcludeFilters(relDir, excludeFilters)) {
      uncovered.push(`${relDir}/`);
    }
  }

  return uncovered;
}
