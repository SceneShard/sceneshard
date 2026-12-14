import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const cliDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(cliDir, "..", "..");

interface CliPackageJson {
  name: string;
  version: string;
  license: string;
  bin: Record<string, string>;
  files: string[];
  dependencies?: Record<string, string>;
  repository: {
    type: string;
    url: string;
    directory: string;
  };
}

describe("npm packaging hygiene & CLI command surface", () => {
  const pkg = JSON.parse(readFileSync(resolve(cliDir, "package.json"), "utf8")) as CliPackageJson;

  it("enforces exact package.json metadata for OIDC Trusted Publishing and dual-licensing", () => {
    expect(pkg.name).toBe("sceneshard");
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect(pkg.license).toBe("MIT OR Apache-2.0");

    // Explicitly no `ss` alias (collides with Linux `ss`)
    expect(pkg.bin).toEqual({ sceneshard: "./dist/cli.js" });
    expect("ss" in pkg.bin).toBe(false);

    // Exact HTTPS repository URL & directory required for npm OIDC provenance verification
    expect(pkg.repository).toEqual({
      type: "git",
      url: "https://github.com/SceneShard/sceneshard.git",
      directory: "packages/cli",
    });

    expect(pkg.files).toEqual(
      expect.arrayContaining([
        "dist",
        "README.md",
        "CHANGELOG.md",
        "LICENSE-MIT",
        "LICENSE-APACHE",
      ]),
    );

    // Zero runtime dependencies
    expect(pkg.dependencies).toBeUndefined();
  });

  it("keeps bundled package LICENSE files byte-identical to root LICENSE files", () => {
    const rootMit = readFileSync(resolve(repoRoot, "LICENSE-MIT"), "utf8");
    const pkgMit = readFileSync(resolve(cliDir, "LICENSE-MIT"), "utf8");
    expect(pkgMit).toBe(rootMit);
    expect(pkgMit).toContain("Copyright (c) 2026 Andrew Parker");

    const rootApache = readFileSync(resolve(repoRoot, "LICENSE-APACHE"), "utf8");
    const pkgApache = readFileSync(resolve(cliDir, "LICENSE-APACHE"), "utf8");
    expect(pkgApache).toBe(rootApache);
    expect(pkgApache).toContain("Apache License");
    expect(pkgApache).toContain("Copyright 2026 Andrew Parker");
  });

  it("does not expose stubbed deploy or export commands", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await runCli(["deploy"])).toBe(1);
      expect(await runCli(["export"])).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("supports --help and --version cleanly", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await runCli(["--version"])).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(pkg.version);

      logSpy.mockClear();
      expect(await runCli(["--help"])).toBe(0);
      const helpText = String(logSpy.mock.calls[0]?.[0] ?? "");
      expect(helpText).toContain("init");
      expect(helpText).toContain("doctor");
      expect(helpText).toContain("preview");

      logSpy.mockClear();
      expect(await runCli(["init", "--help"])).toBe(0);
      const initHelp = String(logSpy.mock.calls[0]?.[0] ?? "");
      expect(initHelp).not.toContain("--hosting");
      expect(initHelp.toLowerCase()).not.toContain("byoc");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("rejects removed --hosting flag on sceneshard init", async () => {
    await expect(runCli(["init", "--hosting", "byoc"])).rejects.toThrow(
      /Unknown option '--hosting'/,
    );
  });
});
