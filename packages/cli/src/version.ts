import { readFileSync } from "node:fs";

interface PackageJsonVersion {
  version?: string;
}

/**
 * Returns the installed `sceneshard` package version from package.json.
 */
export function getCliVersion(): string {
  try {
    const pkgUrl = new URL("../package.json", import.meta.url);
    const raw = readFileSync(pkgUrl, "utf8");
    const parsed = JSON.parse(raw) as PackageJsonVersion;
    if (typeof parsed.version === "string" && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fall back to the release version if package.json cannot be read.
  }
  return "0.0.1";
}
