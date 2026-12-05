import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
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

export interface WebTemplatesProbeResult {
  found: boolean;
  templatesDir?: string;
  matchedVersions: string[];
  hasWebTemplates: boolean;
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

/**
 * Returns candidate OS-standard directories where Godot stores export templates.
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

const WEB_TEMPLATE_FILES = [
  "web_nothreads_release.zip",
  "web_nothreads_debug.zip",
  "web_release.zip",
  "web_debug.zip",
  "web_dlink_nothreads_release.zip",
  "web_dlink_release.zip",
];

/**
 * Checks whether Godot 4 Web export templates exist in standard template directories.
 */
export function probeGodotWebTemplates(
  candidateDirs: string[] = getGodotExportTemplatesDirs(),
): WebTemplatesProbeResult {
  const matchedVersions: string[] = [];
  let foundDir: string | undefined;

  for (const dir of candidateDirs) {
    if (!existsSync(dir)) {
      continue;
    }
    foundDir ??= dir;

    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const versionDir = join(dir, entry.name);
        const hasWeb = WEB_TEMPLATE_FILES.some((file) => existsSync(join(versionDir, file)));
        if (hasWeb) {
          matchedVersions.push(entry.name);
        }
      }
    } catch {
      // Ignore unreadable template directories.
    }
  }

  return {
    found: foundDir !== undefined,
    ...(foundDir ? { templatesDir: foundDir } : {}),
    matchedVersions,
    hasWebTemplates: matchedVersions.length > 0,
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
