import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { formatInitReport, runInit } from "../src/commands/init.js";
import { loadConfig } from "../src/config/loader.js";
import type { ToolchainProbeResult } from "../src/toolchain/probe.js";

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "sceneshard-project-test-"));
  tempDirs.push(dir);
  return dir;
}

const HEALTHY_TOOLCHAIN: ToolchainProbeResult = {
  node: { version: "v22.23.5", major: 22, minor: 23, supported: true },
  godot: { found: true, command: "godot4", version: "4.4.1.stable.official" },
  webTemplates: {
    found: true,
    templatesDir: "/mock/export_templates",
    matchedVersions: ["4.4.1.stable"],
    hasWebTemplates: true,
  },
  cloudflare: {
    cf: { found: true, command: "cf", version: "0.1.0" },
    wrangler: { found: false },
  },
};

const MISSING_TOOLCHAIN: ToolchainProbeResult = {
  node: { version: "v22.23.5", major: 22, minor: 23, supported: true },
  godot: { found: false },
  webTemplates: { found: false, matchedVersions: [], hasWebTemplates: false },
  cloudflare: {
    cf: { found: false },
    wrangler: { found: false },
  },
};

function writeValidGodot4Project(
  dir: string,
  options?: {
    name?: string;
    renderer?: string;
    exportPresets?: string | null;
    withBuildArtifacts?: boolean;
  },
): void {
  const name = options?.name ?? "Space Blaster";
  const renderer = options?.renderer ?? "GL Compatibility";
  writeFileSync(
    join(dir, "project.godot"),
    [
      "config_version=5",
      "",
      "[application]",
      `config/name=${JSON.stringify(name)}`,
      `config/features=PackedStringArray("4.4", ${JSON.stringify(renderer)})`,
      "",
    ].join("\n"),
    "utf8",
  );

  if (options?.exportPresets !== null) {
    const presetsContent =
      options?.exportPresets ??
      [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'export_path="build/web/index.html"',
        "",
        "[preset.0.options]",
        "variant/thread_support=false",
        "variant/extensions_support=false",
        "",
      ].join("\n");
    writeFileSync(join(dir, "export_presets.cfg"), presetsContent, "utf8");
  }

  if (options?.withBuildArtifacts) {
    const buildDir = join(dir, "build", "web");
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(join(buildDir, "index.html"), "<!doctype html><html></html>\n", "utf8");
    writeFileSync(join(buildDir, "index.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d]));
    writeFileSync(join(buildDir, "index.pck"), Buffer.from("GDPC"));
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("sceneshard init", () => {
  it("detects project.godot and export_presets.cfg and scaffolds a loadable sceneshard.config.ts", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, {
      name: "Starlight Drift",
      exportPresets: [
        "[preset.0]",
        'name="Web Release"',
        'platform="Web"',
        "runnable=true",
        'export_path="dist/web/index.html"',
        "",
      ].join("\n"),
    });

    const result = runInit({ cwd: dir });
    expect(result.config.project.name).toBe("Starlight Drift");
    expect(result.config.project.slug).toBe("starlight-drift");
    expect(result.config.web.preset).toBe("Web Release");
    expect(result.config.web.exportDir).toBe("dist/web");
    expect(result.config.web.godotVersion).toBe("4.4");
    expect(result.warnings).toEqual([]);

    const reportText = formatInitReport(result);
    expect(reportText).toContain("Starlight Drift");
    expect(reportText).toContain("dist/web");

    // Verify generated TypeScript file actually loads and validates cleanly
    const loaded = await loadConfig(dir);
    expect(loaded?.validation.valid).toBe(true);
    expect(loaded?.config).toEqual(result.config);
  });

  it("falls back to build/web with a warning when export_presets.cfg is absent", () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, { exportPresets: null });

    const result = runInit({ cwd: dir });
    expect(result.config.web.exportDir).toBe("build/web");
    expect(result.warnings.some((w) => w.includes("export_presets.cfg"))).toBe(true);
  });

  it("refuses to overwrite existing config without --force and overwrites with --force", () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);

    runInit({ cwd: dir });
    expect(() => runInit({ cwd: dir })).toThrow(/already exists/);

    const overwritten = runInit({ cwd: dir, force: true, exportDir: "dist/custom-web" });
    expect(overwritten.config.web.exportDir).toBe("dist/custom-web");
    expect(overwritten.config.hosting?.mode).toBe("hosted");
  });

  it("throws a clear error when project.godot is missing", () => {
    const dir = makeTempProject();
    expect(() => runInit({ cwd: dir })).toThrow(/No project\.godot found/);
  });
});

describe("sceneshard doctor", () => {
  it("passes cleanly on a fully configured Godot 4 Web project with artifacts and toolchain", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, { withBuildArtifacts: true });
    runInit({ cwd: dir });

    const report = await runDoctor({ cwd: dir, probeToolchain: () => HEALTHY_TOOLCHAIN });
    expect(report.ok).toBe(true);
    expect(report.summary.fail).toBe(0);
    expect(report.summary.warn).toBe(0);

    const formatted = formatDoctorReport(report);
    expect(formatted).toContain("[PASS] Godot Web export preset");
    expect(formatted).toContain("[PASS] Exported Web build");
  });

  it("flags missing Web preset when export_presets.cfg only has non-Web presets", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, {
      exportPresets: [
        "[preset.0]",
        'name="Linux"',
        'platform="Linux"',
        "runnable=true",
        'export_path="build/linux/game.x86_64"',
        "",
      ].join("\n"),
    });
    runInit({ cwd: dir });

    const report = await runDoctor({ cwd: dir, probeToolchain: () => HEALTHY_TOOLCHAIN });
    expect(report.ok).toBe(false);
    const presetCheck = report.checks.find((c) => c.id === "web.preset");
    expect(presetCheck?.status).toBe("fail");
    expect(presetCheck?.remediation).toContain("Project -> Export -> Add... -> Web");
  });

  it("flags empty export_path in Web export preset", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, {
      exportPresets: [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'export_path=""',
        "",
      ].join("\n"),
    });
    runInit({ cwd: dir });

    const report = await runDoctor({ cwd: dir, probeToolchain: () => HEALTHY_TOOLCHAIN });
    expect(report.ok).toBe(false);
    const pathCheck = report.checks.find((c) => c.id === "web.export-path");
    expect(pathCheck?.status).toBe("fail");
  });

  it("fails when threaded/GDExtension Web preset conflicts with preview.coopCoep = false", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, {
      exportPresets: [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'export_path="build/web/index.html"',
        "",
        "[preset.0.options]",
        "variant/thread_support=true",
        "variant/extensions_support=true",
        "",
      ].join("\n"),
    });

    writeFileSync(
      join(dir, "sceneshard.config.ts"),
      [
        'import { defineConfig } from "sceneshard";',
        "export default defineConfig({",
        '  project: { name: "Threaded Game" },',
        '  web: { preset: "Web", exportDir: "build/web", godotVersion: "4.4" },',
        "  preview: { coopCoep: false },",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = await runDoctor({ cwd: dir, probeToolchain: () => HEALTHY_TOOLCHAIN });
    expect(report.ok).toBe(false);
    const isoCheck = report.checks.find((c) => c.id === "web.cross-origin-isolation");
    expect(isoCheck?.status).toBe("fail");
    expect(isoCheck?.message).toContain("variant/thread_support=true");
    expect(isoCheck?.message).toContain("variant/extensions_support=true");
  });

  it("fails config validation with migration guidance when legacy BYOC fields are present", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);
    writeFileSync(
      join(dir, "sceneshard.config.ts"),
      [
        "export default {",
        '  project: { name: "Legacy BYOC Game" },',
        '  web: { preset: "Web", exportDir: "build/web", godotVersion: "4.4" },',
        '  hosting: { mode: "byoc", accountId: "0123456789abcdef0123456789abcdef" },',
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = await runDoctor({ cwd: dir, probeToolchain: () => HEALTHY_TOOLCHAIN });
    expect(report.ok).toBe(false);
    const configCheck = report.checks.find((c) => c.id === "config.valid");
    expect(configCheck?.status).toBe("fail");
    expect(configCheck?.message).toContain("hosting.mode");
    expect(configCheck?.message).toContain("hosting.accountId");
    expect(configCheck?.message).toContain("SceneShard Cloud");
  });

  it("reports missing godot binary, templates, and optional cf/wrangler with remediation hints", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);
    runInit({ cwd: dir });

    const report = await runDoctor({ cwd: dir, probeToolchain: () => MISSING_TOOLCHAIN });
    expect(report.ok).toBe(true); // Missing local tools are warnings/info, not hard failures for preview
    expect(report.checks.find((c) => c.id === "toolchain.godot")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "toolchain.web-templates")?.status).toBe("warn");
    const cfCheck = report.checks.find((c) => c.id === "toolchain.cloudflare");
    expect(cfCheck?.status).toBe("info");
    expect(cfCheck?.remediation?.toLowerCase()).not.toContain("byoc");
  });

  it("fails on Godot 3 projects and unsupported Node versions", async () => {
    const dir = makeTempProject();
    writeFileSync(
      join(dir, "project.godot"),
      'config_version=4\n\n[application]\nconfig/name="Legacy"\n',
      "utf8",
    );

    const report = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...MISSING_TOOLCHAIN,
        node: { version: "v18.20.0", major: 18, minor: 20, supported: false },
      }),
    });

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "project.godot-version")?.status).toBe("fail");
    expect(report.checks.find((c) => c.id === "toolchain.node")?.status).toBe("fail");
  });
});
