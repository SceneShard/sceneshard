import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REPO_GIT_URL = "https://github.com/SceneShard/sceneshard.git";
const EXPECTED_LICENSE = "MIT OR Apache-2.0";
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Parse a GitHub Release tag into a target workspace package slug and SemVer version.
 *
 * Supported tag formats:
 * - Unscoped `sceneshard` CLI (`packages/cli`):
 *   - `v<version>` (canonical, e.g. `v0.0.3`)
 *   - `cli-v<version>` (e.g. `cli-v0.0.3`)
 *   - `sceneshard@<version>` (legacy fallback)
 * - Public scoped `@sceneshard/<slug>` packages (`packages/<slug>`):
 *   - `<slug>-v<version>` (canonical, e.g. `protocol-v0.0.1`)
 *   - `@sceneshard/<slug>@<version>` (e.g. `@sceneshard/protocol@0.0.1`)
 */
export function parseReleaseTag(rawTag) {
  const tag = String(rawTag ?? "").trim();
  if (!tag) {
    throw new Error(
      'Missing RELEASE_TAG. Expected "v<version>" for sceneshard or "<slug>-v<version>" for @sceneshard/<slug>.',
    );
  }

  if (tag.startsWith("v")) {
    const version = tag.slice(1);
    if (!SEMVER_PATTERN.test(version)) {
      throw new Error(
        `Invalid SemVer in release tag "${tag}". Expected "v<major>.<minor>.<patch>".`,
      );
    }
    return {
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
      expectedVersion: version,
    };
  }

  if (tag.startsWith("sceneshard@")) {
    const version = tag.slice("sceneshard@".length);
    if (!SEMVER_PATTERN.test(version)) {
      throw new Error(`Invalid SemVer in release tag "${tag}".`);
    }
    return {
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
      expectedVersion: version,
    };
  }

  const scopedAtMatch = /^@sceneshard\/([a-z0-9][a-z0-9-]*)@(.+)$/.exec(tag);
  if (scopedAtMatch) {
    const [, slug, version] = scopedAtMatch;
    if (slug === "cli") {
      throw new Error(
        `Invalid tag "${tag}": packages/cli is published as unscoped "sceneshard" (use "v${version}").`,
      );
    }
    if (!SEMVER_PATTERN.test(version)) {
      throw new Error(`Invalid SemVer in release tag "${tag}".`);
    }
    return {
      slug,
      packageDir: `packages/${slug}`,
      expectedName: `@sceneshard/${slug}`,
      expectedVersion: version,
    };
  }

  const slugTagMatch = /^([a-z0-9][a-z0-9-]*)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
  if (slugTagMatch) {
    const [, slug, version] = slugTagMatch;
    return {
      slug,
      packageDir: `packages/${slug}`,
      expectedName: slug === "cli" ? "sceneshard" : `@sceneshard/${slug}`,
      expectedVersion: version,
    };
  }

  throw new Error(
    `Unsupported release tag "${tag}". Expected "v<version>" for sceneshard (packages/cli) or "<slug>-v<version>" for @sceneshard/<slug> (e.g. "protocol-v0.0.1").`,
  );
}

/**
 * Parse a `workflow_dispatch` package input into a workspace package target.
 */
export function parsePackageInput(rawInput) {
  const input = String(rawInput ?? "").trim() || "packages/cli";

  if (input === "sceneshard" || input === "cli" || input === "packages/cli") {
    return {
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
    };
  }

  const scopedMatch = /^@sceneshard\/([a-z0-9][a-z0-9-]*)$/.exec(input);
  if (scopedMatch) {
    const slug = scopedMatch[1];
    if (slug === "cli") {
      throw new Error('packages/cli is published as unscoped "sceneshard", not "@sceneshard/cli".');
    }
    return {
      slug,
      packageDir: `packages/${slug}`,
      expectedName: `@sceneshard/${slug}`,
    };
  }

  const dirMatch = /^packages\/([a-z0-9][a-z0-9-]*)$/.exec(input);
  if (dirMatch) {
    const slug = dirMatch[1];
    return {
      slug,
      packageDir: `packages/${slug}`,
      expectedName: slug === "cli" ? "sceneshard" : `@sceneshard/${slug}`,
    };
  }

  if (SLUG_PATTERN.test(input)) {
    return {
      slug: input,
      packageDir: `packages/${input}`,
      expectedName: `@sceneshard/${input}`,
    };
  }

  throw new Error(
    `Invalid package input "${input}". Pass "packages/cli", "packages/<slug>", "sceneshard", or "@sceneshard/<slug>".`,
  );
}

/**
 * Resolve and validate a target workspace package for OIDC Trusted Publishing.
 */
export function resolveReleaseTarget({ repoRoot, eventName, releaseTag, packageInput }) {
  if (!repoRoot) {
    throw new Error("repoRoot is required");
  }

  let target;
  if (eventName === "release") {
    target = parseReleaseTag(releaseTag);
  } else if (eventName === "workflow_dispatch") {
    target = { ...parsePackageInput(packageInput), expectedVersion: undefined };
  } else {
    throw new Error(
      `Unsupported GitHub event "${eventName}". Expected "release" or "workflow_dispatch".`,
    );
  }

  const absPackageDir = resolve(repoRoot, target.packageDir);
  const pkgJsonPath = resolve(absPackageDir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`Target package manifest not found at "${target.packageDir}/package.json".`);
  }

  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));

  if (pkg.private === true) {
    throw new Error(
      `Package "${target.packageDir}" is marked "private": true and cannot be published to npm.`,
    );
  }

  if (pkg.name !== target.expectedName) {
    throw new Error(
      `Package name mismatch in "${target.packageDir}/package.json": expected "${target.expectedName}", found "${pkg.name}".`,
    );
  }

  if (typeof pkg.version !== "string" || !SEMVER_PATTERN.test(pkg.version)) {
    throw new Error(
      `Invalid SemVer version "${pkg.version}" in "${target.packageDir}/package.json".`,
    );
  }

  if (target.expectedVersion !== undefined && pkg.version !== target.expectedVersion) {
    throw new Error(
      `Release tag "${releaseTag}" expects version "${target.expectedVersion}", but "${target.packageDir}/package.json" has version "${pkg.version}".`,
    );
  }

  if (pkg.license !== EXPECTED_LICENSE) {
    throw new Error(
      `Package "${pkg.name}" must declare "license": "${EXPECTED_LICENSE}" (found ${JSON.stringify(pkg.license)}).`,
    );
  }

  const repo = pkg.repository;
  if (
    !repo ||
    typeof repo !== "object" ||
    repo.type !== "git" ||
    repo.url !== REPO_GIT_URL ||
    repo.directory !== target.packageDir
  ) {
    throw new Error(
      `Package "${pkg.name}" must set exact OIDC provenance repository metadata: {"type":"git","url":"${REPO_GIT_URL}","directory":"${target.packageDir}"}.`,
    );
  }

  const files = Array.isArray(pkg.files) ? pkg.files : [];
  for (const requiredEntry of ["README.md", "LICENSE-MIT", "LICENSE-APACHE"]) {
    if (!files.includes(requiredEntry)) {
      throw new Error(
        `Package "${pkg.name}" must include "${requiredEntry}" in package.json "files".`,
      );
    }
    const entryPath = resolve(absPackageDir, requiredEntry);
    if (!existsSync(entryPath)) {
      throw new Error(
        `Package "${pkg.name}" is missing required file "${target.packageDir}/${requiredEntry}".`,
      );
    }
  }

  for (const licenseFile of ["LICENSE-MIT", "LICENSE-APACHE"]) {
    const rootLicensePath = resolve(repoRoot, licenseFile);
    const pkgLicensePath = resolve(absPackageDir, licenseFile);
    if (!existsSync(rootLicensePath)) {
      throw new Error(`Missing root "${licenseFile}" in repository root.`);
    }
    const rootText = readFileSync(rootLicensePath, "utf8");
    const pkgText = readFileSync(pkgLicensePath, "utf8");
    if (pkgText !== rootText) {
      throw new Error(
        `"${target.packageDir}/${licenseFile}" differs from root "${licenseFile}". Keep bundled license files byte-identical.`,
      );
    }
  }

  return {
    slug: target.slug,
    packageDir: target.packageDir,
    packageName: pkg.name,
    packageVersion: pkg.version,
  };
}

function assertSingleLine(label, value) {
  if (/[\r\n]/.test(value)) {
    throw new Error(`Unexpected newline in ${label}`);
  }
}

function main() {
  const repoRoot = resolve(import.meta.dirname, "..");
  const resolved = resolveReleaseTarget({
    repoRoot,
    eventName: process.env.EVENT_NAME ?? "",
    releaseTag: process.env.RELEASE_TAG ?? "",
    packageInput: process.env.INPUT_PACKAGE ?? "",
  });

  assertSingleLine("packageDir", resolved.packageDir);
  assertSingleLine("packageName", resolved.packageName);
  assertSingleLine("packageVersion", resolved.packageVersion);

  const githubOutput = process.env.GITHUB_OUTPUT;
  if (githubOutput) {
    appendFileSync(
      githubOutput,
      `package_dir=${resolved.packageDir}\npackage_name=${resolved.packageName}\npackage_version=${resolved.packageVersion}\n`,
      "utf8",
    );
  }

  console.log(
    `Resolved release target: ${resolved.packageName}@${resolved.packageVersion} (${resolved.packageDir})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
