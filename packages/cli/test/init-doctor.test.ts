import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import {
  type DoctorReport,
  formatDoctorReport,
  runDoctor,
  shouldColorizeOutput,
} from "../src/commands/doctor.js";
import { formatInitReport, runInit } from "../src/commands/init.js";
import { loadConfig } from "../src/config/loader.js";
import {
  getGodotExportTemplatesDirs,
  parseGodotVersion,
  probeGodotWebTemplates,
  type ToolchainProbeResult,
} from "../src/toolchain/probe.js";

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
    expect(reportText).toContain("npx sceneshard");
    expect(reportText).toContain("zero `package.json`");
    expect(reportText).toContain("npm i -D sceneshard");

    // Verify generated TypeScript file actually loads and validates cleanly
    const loaded = await loadConfig(dir);
    expect(loaded?.validation.valid).toBe(true);
    expect(loaded?.config).toEqual(result.config);
  });

  it("checks git-root .gitignore rules during init (including subdirectory projects)", () => {
    const repoRoot = makeTempProject();
    mkdirSync(join(repoRoot, ".git"), { recursive: true });
    writeFileSync(join(repoRoot, ".gitignore"), ".godot/\nexport_presets.cfg\n", "utf8");

    writeValidGodot4Project(repoRoot, { name: "Board Classic" });
    const unignoredResult = runInit({ cwd: repoRoot });
    expect(
      unignoredResult.warnings.some(
        (w) => w.includes('Web export directory "build/web" is not ignored') && w.includes(".pck"),
      ),
    ).toBe(true);
    expect(
      unignoredResult.warnings.some(
        (w) =>
          w.includes("export_presets.cfg is ignored by .gitignore") &&
          w.includes("Headless CI exports") &&
          !w.includes("Rung"),
      ),
    ).toBe(true);

    // Subdirectory project exporting to `../../build/tic-tac-toe/web` covered by repo-root `/build/`
    writeFileSync(join(repoRoot, ".gitignore"), ".godot/\n/build/\n", "utf8");
    const subProject = join(repoRoot, "games", "tic-tac-toe");
    mkdirSync(subProject, { recursive: true });
    writeValidGodot4Project(subProject, {
      name: "Tic Tac Toe",
      exportPresets: [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'export_path="../../build/tic-tac-toe/web/index.html"',
        "",
      ].join("\n"),
    });

    const subResult = runInit({ cwd: subProject });
    expect(subResult.warnings).toEqual([]);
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

  it("reports missing godot binary, templates, and optional cf/wrangler with remediation hints", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);
    runInit({ cwd: dir });

    const report = await runDoctor({ cwd: dir, probeToolchain: () => MISSING_TOOLCHAIN });
    expect(report.ok).toBe(true); // Missing local tools are warnings/info, not hard failures for preview
    expect(report.checks.find((c) => c.id === "toolchain.godot")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "toolchain.web-templates")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "toolchain.cloudflare")?.status).toBe("info");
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

  it("clarifies missing Web export templates message and standard OS directory hint", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);
    runInit({ cwd: dir });

    const report = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...MISSING_TOOLCHAIN,
        godot: { found: true, command: "godot4", version: "4.4.1.stable.official" },
      }),
    });

    const tplCheck = report.checks.find((c) => c.id === "toolchain.web-templates");
    expect(tplCheck?.status).toBe("warn");
    expect(tplCheck?.message).toContain("web_release.zip");
    expect(tplCheck?.message).toContain("web_nothreads_release.zip");
    expect(tplCheck?.remediation).toContain("sceneshard templates install --version 4.4.1-stable");
    expect(tplCheck?.remediation).toContain("standard OS export_templates directory");
    expect(tplCheck?.remediation).toContain("SCENESHARD_GODOT_TEMPLATES_DIR");
  });

  it("warns when Godot binary exact template version does not match discovered Web export templates", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);
    writeFileSync(
      join(dir, "project.godot"),
      [
        "config_version=5",
        "",
        "[application]",
        'config/name="Xiang Qi"',
        'config/features=PackedStringArray("4.6", "GL Compatibility")',
        "",
      ].join("\n"),
      "utf8",
    );
    runInit({ cwd: dir });

    const report = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...HEALTHY_TOOLCHAIN,
        godot: { found: true, command: "godot", version: "4.6.dev.custom_build" },
        webTemplates: {
          found: true,
          templatesDir: "/Users/dev/Library/Application Support/Godot/export_templates",
          matchedVersions: ["4.7.2.stable"],
          templates: [
            {
              version: "4.7.2.stable",
              path: "/Users/dev/Library/Application Support/Godot/export_templates/4.7.2.stable",
              isStandardDir: true,
            },
          ],
          hasWebTemplates: true,
        },
      }),
    });

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "toolchain.godot")?.status).toBe("pass");

    const tplCheck = report.checks.find((c) => c.id === "toolchain.web-templates");
    expect(tplCheck?.status).toBe("warn");
    expect(tplCheck?.message).toContain('"4.6.dev"');
    expect(tplCheck?.message).toContain(
      "4.7.2.stable (/Users/dev/Library/Application Support/Godot/export_templates/4.7.2.stable)",
    );
    expect(tplCheck?.remediation).toContain("sceneshard templates install --version");
    expect(tplCheck?.remediation).toContain("SCENESHARD_GODOT_BIN");
  });

  it("warns when matching Web export templates exist only under custom SCENESHARD_GODOT_TEMPLATES_DIR", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir);
    runInit({ cwd: dir });

    const report = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...HEALTHY_TOOLCHAIN,
        godot: { found: true, command: "godot4", version: "4.4.1.stable.official" },
        webTemplates: {
          found: true,
          templatesDir: "/custom/templates",
          matchedVersions: ["4.4.1.stable"],
          templates: [
            {
              version: "4.4.1.stable",
              path: "/custom/templates/4.4.1.stable",
              isStandardDir: false,
            },
          ],
          hasWebTemplates: true,
        },
      }),
    });

    expect(report.ok).toBe(true);
    const tplCheck = report.checks.find((c) => c.id === "toolchain.web-templates");
    expect(tplCheck?.status).toBe("warn");
    expect(tplCheck?.message).toContain("4.4.1.stable (/custom/templates/4.4.1.stable)");
    expect(tplCheck?.message).toContain("standard OS export_templates directory");
    expect(tplCheck?.remediation).toContain("sceneshard templates install --version 4.4.1-stable");
  });

  it("warns when project.godot or web.godotVersion minor version differs from detected Godot binary", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, { withBuildArtifacts: true });
    writeFileSync(
      join(dir, "project.godot"),
      [
        "config_version=5",
        "",
        "[application]",
        'config/name="Xiang Qi"',
        'config/features=PackedStringArray("4.6", "GL Compatibility")',
        "",
      ].join("\n"),
      "utf8",
    );
    runInit({ cwd: dir });

    const tplPath = "/Users/dev/Library/Application Support/Godot/export_templates/4.7.2.stable";
    const report = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...HEALTHY_TOOLCHAIN,
        godot: { found: true, command: "godot4", version: "4.7.2.stable.official.abc123" },
        webTemplates: {
          found: true,
          templatesDir: "/Users/dev/Library/Application Support/Godot/export_templates",
          matchedVersions: ["4.7.2.stable"],
          templates: [{ version: "4.7.2.stable", path: tplPath, isStandardDir: true }],
          hasWebTemplates: true,
        },
      }),
    });

    expect(report.ok).toBe(true);
    const godotCheck = report.checks.find((c) => c.id === "toolchain.godot");
    expect(godotCheck?.status).toBe("warn");
    expect(godotCheck?.message).toContain("4.7");
    expect(godotCheck?.message).toContain('project.godot ("4.6")');
    expect(godotCheck?.message).toContain('sceneshard.config.ts web.godotVersion ("4.6")');
    expect(godotCheck?.remediation).toContain("4.6.x");
    expect(godotCheck?.remediation).toContain("if upgrading to Godot 4.7");

    const tplCheck = report.checks.find((c) => c.id === "toolchain.web-templates");
    expect(tplCheck?.status).toBe("pass");
    expect(tplCheck?.message).toContain(`4.7.2.stable (${tplPath})`);
  });

  it("anchors template checks and hints on project minor and omits upgrade wording when binary is older than project", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, { withBuildArtifacts: true });
    writeFileSync(
      join(dir, "project.godot"),
      [
        "config_version=5",
        "",
        "[application]",
        'config/name="SceneShard Addon"',
        'config/features=PackedStringArray("4.8", "GL Compatibility")',
        "",
      ].join("\n"),
      "utf8",
    );

    const tpl48Path = "/Users/dev/Library/Application Support/Godot/export_templates/4.8.stable";

    // 1. Standard OS templates already match project minor (4.8.stable) while binary on PATH is older (4.6.dev)
    const reportMatchingProjectTpl = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...HEALTHY_TOOLCHAIN,
        godot: { found: true, command: "godot", version: "4.6.dev.custom_build" },
        webTemplates: {
          found: true,
          templatesDir: "/Users/dev/Library/Application Support/Godot/export_templates",
          matchedVersions: ["4.8.stable"],
          templates: [{ version: "4.8.stable", path: tpl48Path, isStandardDir: true }],
          hasWebTemplates: true,
        },
      }),
    });

    const godotCheck = reportMatchingProjectTpl.checks.find((c) => c.id === "toolchain.godot");
    expect(godotCheck?.status).toBe("warn");
    expect(godotCheck?.remediation).toContain("4.8.x");
    expect(godotCheck?.remediation).not.toContain("if upgrading");

    const tplPassCheck = reportMatchingProjectTpl.checks.find(
      (c) => c.id === "toolchain.web-templates",
    );
    expect(tplPassCheck?.status).toBe("pass");
    expect(tplPassCheck?.message).toContain(`4.8.stable (${tpl48Path})`);

    // 2. Installed templates match neither project minor (4.8) nor drifted binary (4.6.dev)
    const tpl45Path = "/Users/dev/Library/Application Support/Godot/export_templates/4.5.stable";
    const reportMismatchedTpl = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...HEALTHY_TOOLCHAIN,
        godot: { found: true, command: "godot", version: "4.6.dev.custom_build" },
        webTemplates: {
          found: true,
          templatesDir: "/Users/dev/Library/Application Support/Godot/export_templates",
          matchedVersions: ["4.5.stable"],
          templates: [{ version: "4.5.stable", path: tpl45Path, isStandardDir: true }],
          hasWebTemplates: true,
        },
      }),
    });

    const tplWarnCheck = reportMismatchedTpl.checks.find((c) => c.id === "toolchain.web-templates");
    expect(tplWarnCheck?.status).toBe("warn");
    expect(tplWarnCheck?.message).toContain("Godot 4.8");
    expect(tplWarnCheck?.remediation).toContain(
      "sceneshard templates install --version 4.8-stable",
    );
    expect(tplWarnCheck?.remediation).not.toContain("4.6");

    // 3. Missing templates with drifted binary also recommends the project's version (4.8-stable)
    const reportMissingTpl = await runDoctor({
      cwd: dir,
      probeToolchain: () => ({
        ...MISSING_TOOLCHAIN,
        godot: { found: true, command: "godot", version: "4.6.dev.custom_build" },
      }),
    });

    const tplMissingCheck = reportMissingTpl.checks.find((c) => c.id === "toolchain.web-templates");
    expect(tplMissingCheck?.status).toBe("warn");
    expect(tplMissingCheck?.remediation).toContain(
      "sceneshard templates install --version 4.8-stable",
    );
    expect(tplMissingCheck?.remediation).not.toContain("4.6");
  });

  it("formats deduplicated version (path) entries identically across human and --json CLI outputs", async () => {
    const root = makeTempProject();
    const projectDir = join(root, "game");
    mkdirSync(projectDir, { recursive: true });
    writeValidGodot4Project(projectDir, { withBuildArtifacts: true });
    writeFileSync(
      join(projectDir, "project.godot"),
      [
        "config_version=5",
        "",
        "[application]",
        'config/name="Board Game"',
        'config/features=PackedStringArray("4.6", "GL Compatibility")',
        "",
      ].join("\n"),
      "utf8",
    );
    runInit({ cwd: projectDir });

    // Create an isolated fake HOME with standard OS export_templates + a symlinked custom dir
    const fakeHome = join(root, "home");
    const stdTemplatesRoot =
      getGodotExportTemplatesDirs("darwin", {}, fakeHome)[0] && process.platform === "darwin"
        ? join(fakeHome, "Library", "Application Support", "Godot", "export_templates")
        : process.platform === "win32"
          ? join(fakeHome, "AppData", "Roaming", "Godot", "export_templates")
          : join(fakeHome, ".local", "share", "godot", "export_templates");

    const tplVersionDir = join(stdTemplatesRoot, "4.7.2.stable");
    mkdirSync(tplVersionDir, { recursive: true });
    writeFileSync(join(tplVersionDir, "web_release.zip"), "PK", "utf8");

    const symlinkTemplatesRoot = join(root, "custom-templates-link");
    symlinkSync(stdTemplatesRoot, symlinkTemplatesRoot, "dir");

    const mockBin = join(root, "mock-godot");
    writeFileSync(
      mockBin,
      `#!${process.execPath}\nconsole.log("4.7.2.stable.official.deadbeef");\n`,
      "utf8",
    );
    chmodSync(mockBin, 0o755);

    const savedEnv = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      APPDATA: process.env.APPDATA,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      SCENESHARD_GODOT_BIN: process.env.SCENESHARD_GODOT_BIN,
      SCENESHARD_GODOT_TEMPLATES_DIR: process.env.SCENESHARD_GODOT_TEMPLATES_DIR,
    };

    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });

    try {
      process.env.HOME = fakeHome;
      process.env.USERPROFILE = fakeHome;
      process.env.APPDATA = join(fakeHome, "AppData", "Roaming");
      process.env.XDG_DATA_HOME = join(fakeHome, ".local", "share");
      process.env.SCENESHARD_GODOT_BIN = mockBin;
      process.env.SCENESHARD_GODOT_TEMPLATES_DIR = symlinkTemplatesRoot;

      const resolvedTplPath = realpathSync(tplVersionDir);
      const expectedFormatted = `4.7.2.stable (${resolvedTplPath})`;

      const humanCode = await runCli(["doctor", "--dir", projectDir]);
      expect(humanCode).toBe(0);
      const humanOutput = stripVTControlCharacters(logs.join("\n"));
      expect(humanOutput).toContain(expectedFormatted);
      expect(humanOutput.split("4.7.2.stable (").length - 1).toBe(1);
      expect(humanOutput).toContain("[WARN] Godot binary:");

      logs.length = 0;
      const jsonCode = await runCli(["doctor", "--dir", projectDir, "--json"]);
      expect(jsonCode).toBe(0);
      const parsedReport = JSON.parse(logs.join("\n")) as DoctorReport;
      expect(parsedReport.ok).toBe(true);

      const jsonTplCheck = parsedReport.checks.find((c) => c.id === "toolchain.web-templates");
      expect(jsonTplCheck?.status).toBe("pass");
      expect(jsonTplCheck?.message).toBe(`Found Web export templates for: ${expectedFormatted}.`);

      const jsonGodotCheck = parsedReport.checks.find((c) => c.id === "toolchain.godot");
      expect(jsonGodotCheck?.status).toBe("warn");
    } finally {
      logSpy.mockRestore();
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = val;
        }
      }
    }
  });

  it("styles PASS/WARN/FAIL/INFO badges only when color is enabled and never in --json output", async () => {
    expect(shouldColorizeOutput({ isTTY: true }, {})).toBe(true);
    expect(shouldColorizeOutput({ isTTY: false }, {})).toBe(false);
    expect(shouldColorizeOutput(undefined, {})).toBe(false);
    expect(shouldColorizeOutput({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
    expect(shouldColorizeOutput({ isTTY: true }, { NODE_DISABLE_COLORS: "1" })).toBe(false);
    expect(shouldColorizeOutput({ isTTY: true }, { TERM: "dumb" })).toBe(false);
    expect(shouldColorizeOutput({ isTTY: false }, { FORCE_COLOR: "1" })).toBe(true);
    expect(shouldColorizeOutput({ isTTY: true }, { FORCE_COLOR: "0" })).toBe(false);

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

    const report = await runDoctor({ cwd: dir, probeToolchain: () => MISSING_TOOLCHAIN });
    const plain = formatDoctorReport(report);
    const colored = formatDoctorReport(report, { color: true });

    expect(plain).not.toContain("\u001b[");
    expect(colored).toContain("\u001b[");
    // Verify all 4 statuses (PASS, WARN, FAIL, INFO) are styled and strip cleanly back to plain text
    expect(report.summary.pass).toBeGreaterThan(0);
    expect(report.summary.warn).toBeGreaterThan(0);
    expect(report.summary.fail).toBeGreaterThan(0);
    expect(report.summary.info).toBeGreaterThan(0);
    expect(stripVTControlCharacters(colored)).toBe(plain);

    const savedForceColor = process.env.FORCE_COLOR;
    const savedNoColor = process.env.NO_COLOR;
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });

    try {
      delete process.env.NO_COLOR;
      process.env.FORCE_COLOR = "1";

      await runCli(["doctor", "--dir", dir]);
      expect(logs.join("\n")).toContain("\u001b[");

      logs.length = 0;
      await runCli(["doctor", "--dir", dir, "--json"]);
      const jsonText = logs.join("\n");
      expect(jsonText).not.toContain("\u001b[");
      expect(() => JSON.parse(jsonText)).not.toThrow();
    } finally {
      logSpy.mockRestore();
      if (savedForceColor === undefined) {
        delete process.env.FORCE_COLOR;
      } else {
        process.env.FORCE_COLOR = savedForceColor;
      }
      if (savedNoColor === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = savedNoColor;
      }
    }
  });

  it("includes mkdir -p <exportDir> in missing export build remediation hint", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, { withBuildArtifacts: false });
    runInit({ cwd: dir });

    const report = await runDoctor({ cwd: dir, probeToolchain: () => HEALTHY_TOOLCHAIN });
    const artifactsCheck = report.checks.find((c) => c.id === "web.export-artifacts");
    expect(artifactsCheck?.status).toBe("info");
    expect(artifactsCheck?.remediation).toContain(
      'mkdir -p build/web && godot --headless --export-release "Web"',
    );

    // Also quotes export directories containing whitespace
    const spacedDir = makeTempProject();
    writeValidGodot4Project(spacedDir, {
      exportPresets: [
        "[preset.0]",
        'name="Web Release"',
        'platform="Web"',
        "runnable=true",
        'export_path="My Builds/web/index.html"',
        "",
      ].join("\n"),
    });
    runInit({ cwd: spacedDir });
    const spacedReport = await runDoctor({
      cwd: spacedDir,
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    const spacedCheck = spacedReport.checks.find((c) => c.id === "web.export-artifacts");
    expect(spacedCheck?.remediation).toContain(
      'mkdir -p "My Builds/web" && godot --headless --export-release "Web Release"',
    );
  });

  it("anchors project resolution to dirname(configPath) when --config is passed without --dir", async () => {
    const repoRoot = makeTempProject();
    const subProjectDir = join(repoRoot, "games", "xiang-qi");
    mkdirSync(subProjectDir, { recursive: true });
    writeValidGodot4Project(subProjectDir, {
      name: "Xiang Qi",
      withBuildArtifacts: true,
    });
    runInit({ cwd: subProjectDir });

    // 1. Programmatic call with explicit configFile and no cwd
    const directReport = await runDoctor({
      configFile: join(subProjectDir, "sceneshard.config.ts"),
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    expect(directReport.ok).toBe(true);
    expect(directReport.cwd).toBe(subProjectDir);
    expect(directReport.checks.find((c) => c.id === "project.exists")?.status).toBe("pass");
    expect(directReport.checks.find((c) => c.id === "config.valid")?.status).toBe("pass");
    expect(directReport.checks.find((c) => c.id === "web.export-artifacts")?.status).toBe("pass");

    // 2. CLI invocation from parent repoRoot using relative `--config games/xiang-qi/sceneshard.config.ts`
    const originalCwd = process.cwd();
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    try {
      process.chdir(repoRoot);
      const exitCode = await runCli([
        "doctor",
        "--config",
        "games/xiang-qi/sceneshard.config.ts",
        "--json",
      ]);
      expect(exitCode).toBe(0);
      const parsed = JSON.parse(logs.join("\n")) as DoctorReport;
      expect(parsed.ok).toBe(true);
      expect(parsed.cwd).toBe(realpathSync(subProjectDir));
      expect(parsed.checks.find((c) => c.id === "project.exists")?.message).toContain("Xiang Qi");
      expect(parsed.checks.find((c) => c.id === "web.export-artifacts")?.status).toBe("pass");
    } finally {
      process.chdir(originalCwd);
      logSpy.mockRestore();
    }
  });

  it("evaluates git-root .gitignore rules in doctor for root and subdirectory Godot projects", async () => {
    const repoRoot = makeTempProject();
    mkdirSync(join(repoRoot, ".git"), { recursive: true });
    // Root .gitignore anchors `/build/` to repo root and gitignores `export_presets.cfg`
    writeFileSync(join(repoRoot, ".gitignore"), "/build/\nexport_presets.cfg\n", "utf8");

    // Subproject A exports to `../../build/alpha/web` (covered by repo-root `/build/`)
    const alphaDir = join(repoRoot, "games", "alpha");
    mkdirSync(alphaDir, { recursive: true });
    writeValidGodot4Project(alphaDir, {
      name: "Alpha",
      exportPresets: [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'export_path="../../build/alpha/web/index.html"',
        "",
      ].join("\n"),
    });
    runInit({ cwd: alphaDir });

    const alphaReport = await runDoctor({
      configFile: join(alphaDir, "sceneshard.config.ts"),
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    expect(alphaReport.ok).toBe(true);
    expect(alphaReport.checks.find((c) => c.id === "web.gitignore-export-dir")?.status).toBe(
      "pass",
    );
    const presetsInfo = alphaReport.checks.find((c) => c.id === "web.gitignore-export-presets");
    expect(presetsInfo?.status).toBe("info");
    expect(presetsInfo?.remediation).toContain("Headless CI exports");
    expect(presetsInfo?.remediation).toContain("signing");
    expect(presetsInfo?.remediation).not.toContain("Rung");

    // Subproject B exports to `build/web` (`games/beta/build/web`), NOT covered by anchored `/build/`
    const betaDir = join(repoRoot, "games", "beta");
    mkdirSync(betaDir, { recursive: true });
    writeValidGodot4Project(betaDir, { name: "Beta" });
    runInit({ cwd: betaDir });

    const betaWarnReport = await runDoctor({
      cwd: betaDir,
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    const unignoredCheck = betaWarnReport.checks.find((c) => c.id === "web.gitignore-export-dir");
    expect(unignoredCheck?.status).toBe("warn");
    expect(unignoredCheck?.remediation).toContain("/games/beta/build/web/");

    // Adding a local `.gitignore` inside `games/beta` resolves the warning
    writeFileSync(join(betaDir, ".gitignore"), "/build/\n!export_presets.cfg\n", "utf8");
    const betaFixedReport = await runDoctor({
      cwd: betaDir,
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    expect(betaFixedReport.checks.find((c) => c.id === "web.gitignore-export-dir")?.status).toBe(
      "pass",
    );
    expect(
      betaFixedReport.checks.find((c) => c.id === "web.gitignore-export-presets"),
    ).toBeUndefined();
  });

  it("emits a non-blocking [INFO] hint when dev/test directories are not covered by exclude_filter", async () => {
    const dir = makeTempProject();
    writeValidGodot4Project(dir, { withBuildArtifacts: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    mkdirSync(join(dir, "addons", "gut"), { recursive: true });
    mkdirSync(join(dir, "benchmarks"), { recursive: true });
    runInit({ cwd: dir });

    const uncoveredReport = await runDoctor({
      cwd: dir,
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    expect(uncoveredReport.ok).toBe(true);
    expect(uncoveredReport.summary.warn).toBe(0);

    const filterCheck = uncoveredReport.checks.find((c) => c.id === "web.exclude-filter");
    expect(filterCheck?.status).toBe("info");
    expect(filterCheck?.message).toContain("tests/, addons/gut/, benchmarks/");
    expect(filterCheck?.remediation).toContain("tests/*, addons/gut/*, benchmarks/*");

    // Covering all three in export_presets.cfg suppresses the hint cleanly
    writeFileSync(
      join(dir, "export_presets.cfg"),
      [
        "[preset.0]",
        'name="Web"',
        'platform="Web"',
        "runnable=true",
        'exclude_filter="tests/*, addons/gut/*, benchmarks/*"',
        'export_path="build/web/index.html"',
        "",
      ].join("\n"),
      "utf8",
    );

    const coveredReport = await runDoctor({
      cwd: dir,
      probeToolchain: () => HEALTHY_TOOLCHAIN,
    });
    expect(coveredReport.checks.find((c) => c.id === "web.exclude-filter")).toBeUndefined();
  });
});

describe("parseGodotVersion & probeGodotWebTemplates", () => {
  it("parses official, custom dev, pre-release, mono, and short Godot version strings", () => {
    expect(parseGodotVersion("4.7.2.stable.official.49a5bc7b6")).toEqual({
      major: 4,
      minor: 7,
      patch: 2,
      majorMinor: "4.7",
      status: "stable",
      templateVersion: "4.7.2.stable",
    });

    expect(parseGodotVersion("4.6.dev.custom_build")).toEqual({
      major: 4,
      minor: 6,
      patch: null,
      majorMinor: "4.6",
      status: "dev",
      templateVersion: "4.6.dev",
    });

    expect(parseGodotVersion("4.8.rc1.official.1234abcd")).toEqual({
      major: 4,
      minor: 8,
      patch: null,
      majorMinor: "4.8",
      status: "rc1",
      templateVersion: "4.8.rc1",
    });

    expect(parseGodotVersion("4.4.1.stable.mono.official.49a5bc7b6")).toEqual({
      major: 4,
      minor: 4,
      patch: 1,
      majorMinor: "4.4",
      status: "stable",
      templateVersion: "4.4.1.stable.mono",
    });

    expect(
      parseGodotVersion("Godot Engine v4.8.stable.official.123456 - https://godotengine.org")
        ?.templateVersion,
    ).toBe("4.8.stable");

    expect(parseGodotVersion("4.6")).toEqual({
      major: 4,
      minor: 6,
      patch: null,
      majorMinor: "4.6",
      status: null,
      templateVersion: null,
    });

    expect(parseGodotVersion("")).toBeNull();
    expect(parseGodotVersion("unknown")).toBeNull();
  });

  it("deduplicates symlinked and duplicate template directories by realpathSync", () => {
    const root = makeTempProject();
    const standardDir = join(root, "standard-templates");
    const tpl472 = join(standardDir, "4.7.2.stable");
    mkdirSync(tpl472, { recursive: true });
    writeFileSync(join(tpl472, "web_nothreads_release.zip"), "PK", "utf8");

    const symlinkRoot = join(root, "symlink-templates");
    symlinkSync(standardDir, symlinkRoot, "dir");

    const customRoot = join(root, "custom-templates");
    mkdirSync(customRoot, { recursive: true });
    // Symlink a single version subdirectory into customRoot pointing at the standard folder
    symlinkSync(tpl472, join(customRoot, "4.7.2.stable"), "dir");
    // Also create a custom-only template version
    const customOnly48 = join(customRoot, "4.8.stable");
    mkdirSync(customOnly48, { recursive: true });
    writeFileSync(join(customOnly48, "web_release.zip"), "PK", "utf8");

    const result = probeGodotWebTemplates(
      [customRoot, symlinkRoot, `${standardDir}/`, standardDir],
      [standardDir],
    );

    expect(result.found).toBe(true);
    expect(result.hasWebTemplates).toBe(true);
    expect(result.matchedVersions).toEqual(["4.7.2.stable", "4.8.stable"]);
    expect(result.templates).toEqual([
      {
        version: "4.7.2.stable",
        path: realpathSync(tpl472),
        isStandardDir: true,
      },
      {
        version: "4.8.stable",
        path: realpathSync(customOnly48),
        isStandardDir: false,
      },
    ]);
  });
});
