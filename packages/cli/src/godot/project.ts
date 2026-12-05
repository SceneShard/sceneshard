import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type GodotIniDocument, parseGodotIni } from "./ini.js";

export interface ParsedGodotProject {
  /** Absolute path to `project.godot` when loaded from disk. */
  path?: string;
  /** `config_version` header (Godot 4 uses `5`; Godot 3 uses `4`). */
  configVersion: number | null;
  /** Whether the project appears to target Godot 4.x. */
  isGodot4: boolean;
  /** Project display name from `[application] config/name`. */
  name: string | null;
  /** Feature tags from `[application] config/features`. */
  features: string[];
  /** Detected Godot version string from `config/features` (e.g. `"4.4"`). */
  godotVersion: string | null;
  /** Detected renderer feature tag (e.g. `"GL Compatibility"`, `"Forward Plus"`, `"Mobile"`). */
  rendererFeature: string | null;
  /** Explicit `[rendering]` renderer method for Web or default, if configured. */
  webRenderingMethod: string | null;
  /** Main scene path from `[application] run/main_scene`. */
  mainScene: string | null;
  /** Raw parsed INI structure. */
  raw: GodotIniDocument;
}

const VERSION_FEATURE_PATTERN = /^\d+\.\d+(?:\.\d+)?$/;
const KNOWN_RENDERERS = new Set(["GL Compatibility", "Forward Plus", "Mobile"]);

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * Parses the contents of a `project.godot` file.
 */
export function parseProjectGodot(content: string, filePath?: string): ParsedGodotProject {
  const raw = parseGodotIni(content);

  const configVersion =
    typeof raw.root.config_version === "number" ? raw.root.config_version : null;
  const app = raw.sections.application ?? {};
  const rendering = raw.sections.rendering ?? {};

  const name = asString(app["config/name"]);
  const features = asStringArray(app["config/features"]);
  const mainScene = asString(app["run/main_scene"]);

  const godotVersion = features.find((feature) => VERSION_FEATURE_PATTERN.test(feature)) ?? null;
  const rendererFeature = features.find((feature) => KNOWN_RENDERERS.has(feature)) ?? null;

  const webRenderingMethod =
    asString(rendering["renderer/rendering_method.web"]) ??
    asString(rendering["renderer/rendering_method"]) ??
    null;

  const isGodot4 = configVersion === 5 || Boolean(godotVersion?.startsWith("4."));

  return {
    ...(filePath ? { path: filePath } : {}),
    configVersion,
    isGodot4,
    name,
    features,
    godotVersion,
    rendererFeature,
    webRenderingMethod,
    mainScene,
    raw,
  };
}

/**
 * Reads and parses `project.godot` inside `projectDir`, or returns `null` if not found.
 */
export function readProjectGodot(projectDir: string): ParsedGodotProject | null {
  const projectFile = join(projectDir, "project.godot");
  if (!existsSync(projectFile)) {
    return null;
  }
  const content = readFileSync(projectFile, "utf8");
  return parseProjectGodot(content, projectFile);
}
