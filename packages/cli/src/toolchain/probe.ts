import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface NodeProbeResult {
  version: string;
  major: number;
  minor: number;
  supported: boolean;
}

export interface BinaryProbeResult {
  found: boolean;
  command?: string;
  version?: string;
}

export interface GodotWebTemplateDir {
  version: string;
  path: string;
  /** Whether this template directory resides under an OS-standard Godot `export_templates` root. */
  isStandardDir?: boolean;
}

export interface WebTemplatesProbeResult {
  found: boolean;
  templatesDir?: string;
  matchedVersions: string[];
  templates?: GodotWebTemplateDir[];
  hasWebTemplates: boolean;
}

export interface ParsedGodotVersion {
  major: number;
  minor: number;
  patch: number | null;
  majorMinor: string;
  status: string | null;
  templateVersion: string | null;
}

export interface ToolchainProbeResult {
  node: NodeProbeResult;
  godot: BinaryProbeResult;
  webTemplates: WebTemplatesProbeResult;
  cloudflare: {
    cf: BinaryProbeResult;
    wrangler: BinaryProbeResult;
  };
}

export type ToolchainProber = () => ToolchainProbeResult;

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 15;

export function parseNodeVersion(versionString: string): NodeProbeResult {
  const cleaned = versionString.replace(/^v/, "");
  const parts = cleaned.split(".");
  const major = Number(parts[0] ?? 0);
  const minor = Number(parts[1] ?? 0);
  const supported = major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR);

  return {
    version: versionString,
    major,
    minor,
    supported,
  };
}

function runVersionCommand(command: string, args: string[]): string | null {
  try {
    const output = execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    }).trim();
    const firstLine = output.split(/\r?\n/).find((line) => line.trim().length > 0);
    return firstLine?.trim() ?? null;
  } catch {
    return null;
  }
}

function probeFirstAvailableBinary(candidates: string[], args: string[]): BinaryProbeResult {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const version = runVersionCommand(candidate, args);
    if (version !== null) {
      return { found: true, command: candidate, version };
    }
  }
  return { found: false };
}

const GODOT_BINARY_VERSION_PATTERN =
  /(?:^|(?<=\s))v?(\d+)\.(\d+)(?:\.(\d+))?(?:\.([A-Za-z][A-Za-z0-9_]*)(?:\.(mono)(?=[.\s-]|$))?)?(?=[.\s-]|$)/;

/**
 * Parses a Godot `--version` string (e.g. `"4.7.2.stable.official.abc123"`, `"4.6.dev.custom_build"`)
 * or project/config version string (e.g. `"4.6"`) into minor and exact template identifiers.
 */
export function parseGodotVersion(versionString: string): ParsedGodotVersion | null {
  const match = GODOT_BINARY_VERSION_PATTERN.exec(versionString.trim());
  if (!match?.[1] || !match[2]) {
    return null;
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patchStr = match[3];
  const patch = patchStr !== undefined ? Number(patchStr) : null;
  const status = match[4] ?? null;
  const mono = match[5] ?? null;

  const majorMinor = `${major}.${minor}`;
  const versionNumber = patchStr !== undefined ? `${major}.${minor}.${patchStr}` : majorMinor;
  const templateVersion = status ? `${versionNumber}.${status}${mono ? `.${mono}` : ""}` : null;

  return {
    major,
    minor,
    patch,
    majorMinor,
    status,
    templateVersion,
  };
}

function getStandardGodotExportTemplatesDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  const dirs: string[] = [];

  if (platform === "darwin") {
    dirs.push(join(home, "Library", "Application Support", "Godot", "export_templates"));
  } else if (platform === "win32") {
    if (env.APPDATA) {
      dirs.push(join(env.APPDATA, "Godot", "export_templates"));
    }
    dirs.push(join(home, "AppData", "Roaming", "Godot", "export_templates"));
  } else {
    const xdgData = env.XDG_DATA_HOME || join(home, ".local", "share");
    dirs.push(join(xdgData, "godot", "export_templates"));
  }

  return [...new Set(dirs)];
}

/**
 * Returns candidate OS-standard directories where Godot stores export templates
 * (prepended with `SCENESHARD_GODOT_TEMPLATES_DIR` when set).
 */
export function getGodotExportTemplatesDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  const dirs: string[] = [];

  if (env.SCENESHARD_GODOT_TEMPLATES_DIR) {
    dirs.push(env.SCENESHARD_GODOT_TEMPLATES_DIR);
  }

  dirs.push(...getStandardGodotExportTemplatesDirs(platform, env, home));

  return [...new Set(dirs)];
}

const WEB_TEMPLATE_FILES = [
  "web_nothreads_release.zip",
  "web_nothreads_debug.zip",
  "web_release.zip",
  "web_debug.zip",
  "web_dlink_nothreads_release.zip",
  "web_dlink_release.zip",
];

function tryRealpath(targetPath: string): string | null {
  try {
    return realpathSync(targetPath);
  } catch {
    return null;
  }
}

/**
 * Checks whether Godot 4 Web export templates exist in candidate template directories,
 * deduplicating discovered template folders by resolved realpath.
 */
export function probeGodotWebTemplates(
  candidateDirs?: string[],
  standardDirs?: string[],
): WebTemplatesProbeResult {
  const dirs = candidateDirs ?? getGodotExportTemplatesDirs();
  const effectiveStandardDirs =
    standardDirs ?? (candidateDirs === undefined ? getStandardGodotExportTemplatesDirs() : dirs);

  const standardRootRealpaths = new Set<string>();
  for (const stdDir of effectiveStandardDirs) {
    const real = tryRealpath(stdDir);
    if (real) {
      standardRootRealpaths.add(real);
    }
  }

  const byRealpath = new Map<string, GodotWebTemplateDir>();
  let foundDir: string | undefined;

  for (const dir of dirs) {
    const dirReal = tryRealpath(dir);
    if (!dirReal) {
      continue;
    }
    foundDir ??= dirReal;
    const isStandardRoot = standardRootRealpaths.has(dirReal);

    try {
      const entries = readdirSync(dirReal, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) {
          continue;
        }
        const versionReal = tryRealpath(join(dirReal, entry.name));
        if (!versionReal) {
          continue;
        }
        const hasWeb = WEB_TEMPLATE_FILES.some((file) => existsSync(join(versionReal, file)));
        if (!hasWeb) {
          continue;
        }

        const existing = byRealpath.get(versionReal);
        if (existing) {
          if (isStandardRoot && !existing.isStandardDir) {
            existing.version = entry.name;
            existing.isStandardDir = true;
          }
        } else {
          byRealpath.set(versionReal, {
            version: entry.name,
            path: versionReal,
            isStandardDir: isStandardRoot,
          });
        }
      }
    } catch {
      // Ignore unreadable template directories.
    }
  }

  const templates = [...byRealpath.values()];
  const matchedVersions = [...new Set(templates.map((t) => t.version))];

  return {
    found: foundDir !== undefined,
    ...(foundDir ? { templatesDir: foundDir } : {}),
    matchedVersions,
    templates,
    hasWebTemplates: templates.length > 0,
  };
}

/**
 * Probes the local machine for Node.js, Godot binary & Web export templates, and Cloudflare CLIs (`cf` / `wrangler`).
 */
export function probeLocalToolchain(): ToolchainProbeResult {
  const node = parseNodeVersion(process.version);

  const godotCandidates = [
    process.env.SCENESHARD_GODOT_BIN ?? "",
    process.env.GODOT_BIN ?? "",
    "godot4",
    "godot",
    ...(process.platform === "darwin" ? ["/Applications/Godot.app/Contents/MacOS/Godot"] : []),
  ].filter(Boolean);

  const godot = probeFirstAvailableBinary(godotCandidates, ["--version"]);
  const webTemplates = probeGodotWebTemplates();

  const cf = probeFirstAvailableBinary(["cf"], ["--version"]);
  const wrangler = probeFirstAvailableBinary(["wrangler"], ["--version"]);

  return {
    node,
    godot,
    webTemplates,
    cloudflare: { cf, wrangler },
  };
}
