import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parsePackageInput,
  parseReleaseTag,
  resolveReleaseTarget,
} from "../../../scripts/resolve-release-target.mjs";

const cliDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(cliDir, "..", "..");
const cliPkg = JSON.parse(readFileSync(resolve(cliDir, "package.json"), "utf8")) as {
  version: string;
};

describe("multi-package npm OIDC release target resolver", () => {
  const tempDirs: string[] = [];

  function createFixtureMonorepo(
    slug: string,
    pkgOverrides: Record<string, unknown> = {},
    options: { omitReadme?: boolean; driftLicense?: boolean } = {},
  ): string {
    const dir = mkdtempSync(resolve(tmpdir(), "sceneshard-release-test-"));
    tempDirs.push(dir);

    const mit = readFileSync(resolve(repoRoot, "LICENSE-MIT"), "utf8");
    const apache = readFileSync(resolve(repoRoot, "LICENSE-APACHE"), "utf8");
    writeFileSync(resolve(dir, "LICENSE-MIT"), mit, "utf8");
    writeFileSync(resolve(dir, "LICENSE-APACHE"), apache, "utf8");

    const pkgDir = resolve(dir, "packages", slug);
    mkdirSync(pkgDir, { recursive: true });
    if (!options.omitReadme) {
      writeFileSync(resolve(pkgDir, "README.md"), `# @sceneshard/${slug}\n`, "utf8");
    }
    writeFileSync(
      resolve(pkgDir, "LICENSE-MIT"),
      options.driftLicense ? `${mit}\ndrifted\n` : mit,
      "utf8",
    );
    writeFileSync(resolve(pkgDir, "LICENSE-APACHE"), apache, "utf8");

    const manifest = {
      name: slug === "cli" ? "sceneshard" : `@sceneshard/${slug}`,
      version: "0.0.1",
      license: "MIT OR Apache-2.0",
      repository: {
        type: "git",
        url: "https://github.com/SceneShard/sceneshard.git",
        directory: `packages/${slug}`,
      },
      files: ["dist", "README.md", "LICENSE-MIT", "LICENSE-APACHE"],
      ...pkgOverrides,
    };
    writeFileSync(resolve(pkgDir, "package.json"), JSON.stringify(manifest, null, 2), "utf8");

    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses unscoped CLI and scoped @sceneshard/* release tags", () => {
    expect(parseReleaseTag("v0.0.3")).toEqual({
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
      expectedVersion: "0.0.3",
    });

    expect(parseReleaseTag("cli-v0.0.3")).toEqual({
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
      expectedVersion: "0.0.3",
    });

    expect(parseReleaseTag("protocol-v0.1.0-alpha.1")).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      expectedName: "@sceneshard/protocol",
      expectedVersion: "0.1.0-alpha.1",
    });

    expect(() => parseReleaseTag("")).toThrow(/Missing RELEASE_TAG/);
    expect(() => parseReleaseTag("vnot-semver")).toThrow(/Invalid SemVer/);
    expect(() => parseReleaseTag("fix-negative-values")).toThrow(/Unsupported release tag/);
    expect(() => parseReleaseTag("sceneshard@0.0.3")).toThrow(/Unsupported release tag/);
    expect(() => parseReleaseTag("@sceneshard/protocol@0.0.1")).toThrow(/Unsupported release tag/);
    expect(() => parseReleaseTag("@sceneshard/cli@0.0.1")).toThrow(/Unsupported release tag/);
    expect(() => parseReleaseTag("../evil-v0.0.1")).toThrow(/Unsupported release tag/);
  });

  it("parses workflow_dispatch package inputs safely", () => {
    expect(parsePackageInput("")).toEqual({
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
    });
    expect(parsePackageInput("sceneshard")).toEqual({
      slug: "cli",
      packageDir: "packages/cli",
      expectedName: "sceneshard",
    });
    expect(parsePackageInput("packages/protocol")).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      expectedName: "@sceneshard/protocol",
    });
    expect(parsePackageInput("@sceneshard/protocol")).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      expectedName: "@sceneshard/protocol",
    });

    expect(() => parsePackageInput("@sceneshard/cli")).toThrow(/unscoped "sceneshard"/);
    expect(() => parsePackageInput("packages/../cli")).toThrow(/Invalid package input/);
  });

  it("validates real workspace packages/cli for release and workflow_dispatch", () => {
    expect(
      resolveReleaseTarget({
        repoRoot,
        eventName: "release",
        releaseTag: `v${cliPkg.version}`,
      }),
    ).toEqual({
      slug: "cli",
      packageDir: "packages/cli",
      packageName: "sceneshard",
      packageVersion: cliPkg.version,
    });

    expect(
      resolveReleaseTarget({
        repoRoot,
        eventName: "workflow_dispatch",
        packageInput: "packages/cli",
      }),
    ).toEqual({
      slug: "cli",
      packageDir: "packages/cli",
      packageName: "sceneshard",
      packageVersion: cliPkg.version,
    });
  });

  it("validates scoped @sceneshard/protocol package metadata and OIDC provenance fields", () => {
    const fixtureRoot = createFixtureMonorepo("protocol", { version: "0.0.1" });

    expect(
      resolveReleaseTarget({
        repoRoot: fixtureRoot,
        eventName: "release",
        releaseTag: "protocol-v0.0.1",
      }),
    ).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      packageName: "@sceneshard/protocol",
      packageVersion: "0.0.1",
    });

    expect(
      resolveReleaseTarget({
        repoRoot: fixtureRoot,
        eventName: "workflow_dispatch",
        packageInput: "@sceneshard/protocol",
      }),
    ).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      packageName: "@sceneshard/protocol",
      packageVersion: "0.0.1",
    });
  });

  it("rejects version mismatches, private packages, drifted licenses, and bad repository directory", () => {
    const validRoot = createFixtureMonorepo("protocol", { version: "0.0.1" });
    expect(() =>
      resolveReleaseTarget({
        repoRoot: validRoot,
        eventName: "release",
        releaseTag: "protocol-v0.0.2",
      }),
    ).toThrow(/expects version "0.0.2"/);

    const privateRoot = createFixtureMonorepo("godot-addon", { private: true });
    expect(() =>
      resolveReleaseTarget({
        repoRoot: privateRoot,
        eventName: "workflow_dispatch",
        packageInput: "packages/godot-addon",
      }),
    ).toThrow(/"private": true/);

    const badRepoRoot = createFixtureMonorepo("protocol", {
      repository: {
        type: "git",
        url: "https://github.com/SceneShard/sceneshard.git",
        directory: "packages/wrong",
      },
    });
    expect(() =>
      resolveReleaseTarget({
        repoRoot: badRepoRoot,
        eventName: "release",
        releaseTag: "protocol-v0.0.1",
      }),
    ).toThrow(/OIDC provenance repository metadata/);

    const driftedRoot = createFixtureMonorepo("protocol", {}, { driftLicense: true });
    expect(() =>
      resolveReleaseTarget({
        repoRoot: driftedRoot,
        eventName: "release",
        releaseTag: "protocol-v0.0.1",
      }),
    ).toThrow(/differs from root "LICENSE-MIT"/);
  });

  it("keeps release.yml preflight isolated from npm-publish and uses npm stage publish", () => {
    const workflow = readFileSync(resolve(repoRoot, ".github/workflows/release.yml"), "utf8");
    const [preflightBlock, stageBlock] = workflow.split(/\n {2}stage:\n/);

    expect(preflightBlock).toBeDefined();
    expect(stageBlock).toBeDefined();

    // Preflight dry-run job must never request npm-publish environment or OIDC id-token: write
    expect(preflightBlock).toContain("  preflight:\n");
    expect(preflightBlock).not.toContain("environment: npm-publish");
    expect(preflightBlock).not.toContain("id-token: write");
    expect(preflightBlock).toContain("run: npm pack --dry-run");

    // Stage job must require preflight, skip dry_run == true, bind npm-publish, and run npm stage publish
    expect(stageBlock).toContain("needs: preflight");
    expect(stageBlock).toContain(
      "if: github.event_name == 'release' || (github.event_name == 'workflow_dispatch' && inputs.dry_run == false)",
    );
    expect(stageBlock).toContain("environment: npm-publish");
    expect(stageBlock).toContain("id-token: write");
    expect(stageBlock).toContain("min >= 15");
    expect(stageBlock).toContain("run: npm stage publish --provenance --access public");
    expect(workflow).not.toMatch(/run:\s*npm publish\b/);
  });
});
