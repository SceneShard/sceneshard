/**
 * Deployment model for a SceneShard project.
 * - `"hosted"`: SceneShard managed multi-tenant hosting (`*.sceneshard.app`).
 * - `"byoc"`: Bring Your Own Cloudflare account (`*.workers.dev` or custom zone).
 */
export type HostingMode = "hosted" | "byoc";

export interface ProjectConfig {
  /** Human-readable project name (typically matching Godot's `config/name`). */
  name: string;
  /** URL-safe DNS label slug (lowercase alphanumeric and hyphens, e.g. `"starlight-drift"`). */
  slug?: string;
}

export interface GodotWebExportConfig {
  /** Name of the Godot 4 Web export preset in `export_presets.cfg` (e.g. `"Web"`). */
  preset?: string;
  /** Path to the exported Godot 4 Web build directory (relative to project root or absolute). */
  exportDir: string;
  /** Godot major.minor (or major.minor.patch) version detected from `project.godot` (e.g. `"4.4"`). */
  godotVersion?: string;
}

export interface HostingConfig {
  /** Hosting mode: `"hosted"` (SceneShard SaaS) or `"byoc"` (Bring Your Own Cloudflare). */
  mode: HostingMode;
  /** Optional custom hostname (without protocol or path, e.g. `"play.studio.com"`). */
  domain?: string;
  /** Optional Cloudflare account ID (applicable when `mode` is `"byoc"`). */
  accountId?: string;
}

export interface PreviewConfig {
  /** Local preview server port (default: `8080`; `0` picks an ephemeral port). */
  port?: number;
  /** Local bind host (default: `"127.0.0.1"`). */
  host?: string;
  /**
   * Serve `Cross-Origin-Opener-Policy: same-origin` and
   * `Cross-Origin-Embedder-Policy: require-corp` headers (default: `true`).
   * Required for threaded and GDExtension (`SharedArrayBuffer`) Godot 4 Web exports.
   */
  coopCoep?: boolean;
}

export interface SceneShardConfig {
  /** Project metadata. */
  project: ProjectConfig;
  /** Godot 4 Web export configuration. */
  web: GodotWebExportConfig;
  /** Optional hosting target configuration. */
  hosting?: HostingConfig;
  /** Optional local preview server defaults. */
  preview?: PreviewConfig;
}

export type ValidationSeverity = "error" | "warning";

export interface ConfigValidationIssue {
  severity: ValidationSeverity;
  path: string;
  message: string;
}

export interface ConfigValidationResult {
  valid: boolean;
  issues: ConfigValidationIssue[];
  config?: SceneShardConfig;
}

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const GODOT_VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/;
const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const ALLOWED_TOP_LEVEL_KEYS = new Set(["project", "web", "hosting", "preview"]);
const ALLOWED_PROJECT_KEYS = new Set(["name", "slug"]);
const ALLOWED_WEB_KEYS = new Set(["preset", "exportDir", "godotVersion"]);
const ALLOWED_HOSTING_KEYS = new Set(["mode", "domain", "accountId"]);
const ALLOWED_PREVIEW_KEYS = new Set(["port", "host", "coopCoep"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function warnUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  issues: ConfigValidationIssue[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      const fullPath = prefix ? `${prefix}.${key}` : key;
      issues.push({
        severity: "warning",
        path: fullPath,
        message: `Unknown configuration key "${fullPath}".`,
      });
    }
  }
}

/**
 * Identity helper providing full TypeScript type inference and validation for `sceneshard.config.ts`.
 */
export function defineConfig(config: SceneShardConfig): SceneShardConfig {
  return config;
}

/**
 * Converts a human-readable Godot project name into a DNS-safe lowercase slug.
 */
export function slugifyProjectName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");

  return normalized.length > 0 ? normalized : "godot-game";
}

/**
 * Validates an arbitrary runtime value against the `SceneShardConfig` schema.
 */
export function validateConfig(input: unknown): ConfigValidationResult {
  const issues: ConfigValidationIssue[] = [];

  if (!isPlainObject(input)) {
    issues.push({
      severity: "error",
      path: "$",
      message:
        "Configuration must export a plain object (e.g. `export default defineConfig({ ... })`).",
    });
    return { valid: false, issues };
  }

  warnUnknownKeys(input, ALLOWED_TOP_LEVEL_KEYS, "", issues);

  // Validate `project`
  const project = input.project;
  if (!isPlainObject(project)) {
    issues.push({
      severity: "error",
      path: "project",
      message: "`project` must be an object containing at least `name`.",
    });
  } else {
    warnUnknownKeys(project, ALLOWED_PROJECT_KEYS, "project", issues);

    if (typeof project.name !== "string" || project.name.trim().length === 0) {
      issues.push({
        severity: "error",
        path: "project.name",
        message: "`project.name` must be a non-empty string.",
      });
    }

    if (project.slug !== undefined) {
      if (typeof project.slug !== "string" || !SLUG_PATTERN.test(project.slug)) {
        issues.push({
          severity: "error",
          path: "project.slug",
          message:
            "`project.slug` must be 1–63 lowercase alphanumeric characters or hyphens, starting and ending with an alphanumeric character.",
        });
      }
    }
  }

  // Validate `web`
  const web = input.web;
  if (!isPlainObject(web)) {
    issues.push({
      severity: "error",
      path: "web",
      message: "`web` must be an object containing at least `exportDir`.",
    });
  } else {
    warnUnknownKeys(web, ALLOWED_WEB_KEYS, "web", issues);

    if (
      typeof web.exportDir !== "string" ||
      web.exportDir.trim().length === 0 ||
      web.exportDir.includes("\0")
    ) {
      issues.push({
        severity: "error",
        path: "web.exportDir",
        message: "`web.exportDir` must be a non-empty filesystem path string.",
      });
    }

    if (web.preset !== undefined) {
      if (typeof web.preset !== "string" || web.preset.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "web.preset",
          message: "`web.preset` must be a non-empty string when provided.",
        });
      }
    }

    if (web.godotVersion !== undefined) {
      if (typeof web.godotVersion !== "string" || !GODOT_VERSION_PATTERN.test(web.godotVersion)) {
        issues.push({
          severity: "error",
          path: "web.godotVersion",
          message: '`web.godotVersion` must look like `"4.4"` or `"4.4.1"`.',
        });
      } else if (!web.godotVersion.startsWith("4.")) {
        issues.push({
          severity: "warning",
          path: "web.godotVersion",
          message: `SceneShard targets Godot 4.x Web exports (configured version: "${web.godotVersion}").`,
        });
      }
    }
  }

  // Validate optional `hosting`
  const hosting = input.hosting;
  if (hosting !== undefined) {
    if (!isPlainObject(hosting)) {
      issues.push({
        severity: "error",
        path: "hosting",
        message: "`hosting` must be an object when provided.",
      });
    } else {
      warnUnknownKeys(hosting, ALLOWED_HOSTING_KEYS, "hosting", issues);

      if (hosting.mode !== "hosted" && hosting.mode !== "byoc") {
        issues.push({
          severity: "error",
          path: "hosting.mode",
          message: '`hosting.mode` must be either `"hosted"` or `"byoc"`.',
        });
      }

      if (hosting.domain !== undefined) {
        if (typeof hosting.domain !== "string" || !HOSTNAME_PATTERN.test(hosting.domain)) {
          issues.push({
            severity: "error",
            path: "hosting.domain",
            message:
              '`hosting.domain` must be a valid domain name without protocol or path (e.g. `"play.studio.com"`).',
          });
        }
      }

      if (hosting.accountId !== undefined) {
        if (typeof hosting.accountId !== "string" || hosting.accountId.trim().length === 0) {
          issues.push({
            severity: "error",
            path: "hosting.accountId",
            message: "`hosting.accountId` must be a non-empty string when provided.",
          });
        } else if (hosting.mode === "hosted") {
          issues.push({
            severity: "warning",
            path: "hosting.accountId",
            message:
              '`hosting.accountId` is only used when `hosting.mode` is `"byoc"` and will be ignored in `"hosted"` mode.',
          });
        }
      }
    }
  }

  // Validate optional `preview`
  const preview = input.preview;
  if (preview !== undefined) {
    if (!isPlainObject(preview)) {
      issues.push({
        severity: "error",
        path: "preview",
        message: "`preview` must be an object when provided.",
      });
    } else {
      warnUnknownKeys(preview, ALLOWED_PREVIEW_KEYS, "preview", issues);

      if (preview.port !== undefined) {
        if (
          typeof preview.port !== "number" ||
          !Number.isInteger(preview.port) ||
          preview.port < 0 ||
          preview.port > 65535
        ) {
          issues.push({
            severity: "error",
            path: "preview.port",
            message: "`preview.port` must be an integer between 0 and 65535.",
          });
        }
      }

      if (preview.host !== undefined) {
        if (typeof preview.host !== "string" || preview.host.trim().length === 0) {
          issues.push({
            severity: "error",
            path: "preview.host",
            message: "`preview.host` must be a non-empty string when provided.",
          });
        }
      }

      if (preview.coopCoep !== undefined && typeof preview.coopCoep !== "boolean") {
        issues.push({
          severity: "error",
          path: "preview.coopCoep",
          message: "`preview.coopCoep` must be a boolean when provided.",
        });
      }
    }
  }

  const hasErrors = issues.some((issue) => issue.severity === "error");
  if (hasErrors) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    issues,
    config: input as unknown as SceneShardConfig,
  };
}
