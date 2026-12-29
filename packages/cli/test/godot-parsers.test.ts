import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  evaluateExportDirGitIgnore,
  evaluateGitIgnore,
  findGitWorktreeRoot,
} from "../src/git/gitignore.js";
import {
  findUncoveredDevTestDirs,
  isDirCoveredByExcludeFilters,
  parseExcludeFilters,
  parseExportPresets,
  requiresCrossOriginIsolation,
  resolveExportDirFromPath,
  selectWebPreset,
} from "../src/godot/export-presets.js";
import { parseGodotIni, parseGodotValue } from "../src/godot/ini.js";
import { parseProjectGodot } from "../src/godot/project.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sceneshard-parsers-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("parseGodotIni & parseGodotValue", () => {
  it("parses Godot literal types including PackedStringArray, booleans, numbers, and escapes", () => {
    expect(parseGodotValue('"Hello \\"Godot\\"\\nLine 2"')).toBe('Hello "Godot"\nLine 2');
    expect(parseGodotValue("true")).toBe(true);
    expect(parseGodotValue("false")).toBe(false);
    expect(parseGodotValue("5")).toBe(5);
    expect(parseGodotValue('PackedStringArray("4.4", "GL Compatibility")')).toEqual([
      "4.4",
      "GL Compatibility",
    ]);
    expect(parseGodotValue('PoolStringArray("3.5")')).toEqual(["3.5"]);
  });

  it("handles comments, sections, and multiline quoted strings", () => {
    const doc = parseGodotIni(`
; Godot ConfigFile header
config_version=5

[preset.0.options]
html/head_include="<meta name=\\"theme-color\\" content=\\"#000000\\">
<style>body { margin: 0; }</style>"
variant/thread_support=true
`);

    expect(doc.root.config_version).toBe(5);
    expect(doc.sections["preset.0.options"]?.["variant/thread_support"]).toBe(true);
    expect(doc.sections["preset.0.options"]?.["html/head_include"]).toContain("<style>body");
  });
});

describe("parseProjectGodot", () => {
  it("extracts Godot 4 project metadata and features", () => {
    const parsed = parseProjectGodot(`
config_version=5

[application]
config/name="Starlight Drift"
run/main_scene="res://scenes/main.tscn"
config/features=PackedStringArray("4.4", "GL Compatibility")

[rendering]
renderer/rendering_method="gl_compatibility"
`);

    expect(parsed.configVersion).toBe(5);
    expect(parsed.isGodot4).toBe(true);
    expect(parsed.name).toBe("Starlight Drift");
    expect(parsed.godotVersion).toBe("4.4");
    expect(parsed.rendererFeature).toBe("GL Compatibility");
    expect(parsed.webRenderingMethod).toBe("gl_compatibility");
    expect(parsed.mainScene).toBe("res://scenes/main.tscn");
  });

  it("detects legacy Godot 3 projects as non-Godot-4", () => {
    const parsed = parseProjectGodot(`
config_version=4

[application]
config/name="Old Godot 3 Project"
config/features=PoolStringArray("3.5")
`);

    expect(parsed.configVersion).toBe(4);
    expect(parsed.isGodot4).toBe(false);
    expect(parsed.godotVersion).toBe("3.5");
  });
});

describe("parseExportPresets", () => {
  it("resolves directories from export_path across POSIX and Windows styles", () => {
    expect(resolveExportDirFromPath("build/web/index.html")).toBe("build/web");
    expect(resolveExportDirFromPath("index.html")).toBe(".");
    expect(resolveExportDirFromPath("exports\\web\\game.htm")).toBe("exports/web");
    expect(resolveExportDirFromPath("dist/web/")).toBe("dist/web");
    expect(resolveExportDirFromPath("   ")).toBeNull();
  });

  it("parses presets, Web options, and cross-origin isolation flags", () => {
    const parsed = parseExportPresets(`
[preset.0]
name="Linux"
platform="Linux"
runnable=true
export_path="build/linux/game.x86_64"

[preset.0.options]
binary_format/architecture="x86_64"

[preset.1]
name="Web"
platform="Web"
runnable=true
export_path="build/web/index.html"

[preset.1.options]
variant/thread_support=true
variant/extensions_support=false
progressive_web_app/enabled=true

[preset.2]
name="Web Single Thread"
platform="Web"
runnable=false
export_path=""

[preset.2.options]
variant/thread_support=false
variant/extensions_support=false
`);

    expect(parsed.presets).toHaveLength(3);
    expect(parsed.webPresets).toHaveLength(2);

    const webMain = selectWebPreset(parsed);
    expect(webMain?.name).toBe("Web");
    expect(webMain?.exportDir).toBe("build/web");
    expect(webMain?.webOptions).toEqual({
      threadSupport: true,
      extensionsSupport: false,
      pwaEnabled: true,
    });
    expect(webMain && requiresCrossOriginIsolation(webMain)).toBe(true);

    const webSingle = selectWebPreset(parsed, "Web Single Thread");
    expect(webSingle?.name).toBe("Web Single Thread");
    expect(webSingle?.exportDir).toBeNull();
    expect(webSingle && requiresCrossOriginIsolation(webSingle)).toBe(false);
  });

  it("parses exclude_filter patterns and detects uncovered dev/test directories", () => {
    const parsed = parseExportPresets(`
[preset.0]
name="Web"
platform="Web"
runnable=true
exclude_filter="tests/*, res://addons/gut/*, README.md"
export_path="build/web/index.html"
`);

    const webPreset = selectWebPreset(parsed);
    expect(webPreset?.excludeFilter).toBe("tests/*, res://addons/gut/*, README.md");
    expect(webPreset?.excludeFilters).toEqual(["tests/*", "res://addons/gut/*", "README.md"]);
    expect(parseExcludeFilters("  tests/* , , addons/gdUnit4/*  ")).toEqual([
      "tests/*",
      "addons/gdUnit4/*",
    ]);

    expect(isDirCoveredByExcludeFilters("tests", ["tests/*"])).toBe(true);
    expect(isDirCoveredByExcludeFilters("test", ["tests/*"])).toBe(false);
    expect(isDirCoveredByExcludeFilters("addons/gut", ["res://addons/gut/*"])).toBe(true);
    expect(isDirCoveredByExcludeFilters("addons/gdUnit4", ["addons/*"])).toBe(true);
    expect(isDirCoveredByExcludeFilters("tests", ["tests/*.txt"])).toBe(false);

    const projectDir = makeTempDir();
    mkdirSync(join(projectDir, "tests"), { recursive: true });
    mkdirSync(join(projectDir, "test"), { recursive: true });
    mkdirSync(join(projectDir, "addons", "gut"), { recursive: true });
    mkdirSync(join(projectDir, "addons", "gdUnit4"), { recursive: true });
    mkdirSync(join(projectDir, "benchmarks"), { recursive: true });
    // `.gdignore` excludes a folder from Godot imports/exports automatically
    writeFileSync(join(projectDir, "benchmarks", ".gdignore"), "", "utf8");

    expect(findUncoveredDevTestDirs(projectDir, webPreset?.excludeFilters ?? [])).toEqual([
      "test/",
      "addons/gdUnit4/",
    ]);
  });
});

describe("git worktree & hierarchical .gitignore evaluation", () => {
  it("evaluates root, nested, anchored, negated, and linked-worktree gitignore rules accurately", () => {
    const outerDir = makeTempDir("sceneshard-git-outer-");
    const repoRoot = join(outerDir, "repo");
    const gameDir = join(repoRoot, "games", "tic-tac-toe");
    mkdirSync(join(repoRoot, ".git", "info"), { recursive: true });
    mkdirSync(gameDir, { recursive: true });

    writeFileSync(join(repoRoot, ".git", "info", "exclude"), "local-only/\n", "utf8");
    writeFileSync(
      join(repoRoot, ".gitignore"),
      ["# Root rules", "/build/", "export_presets.cfg", "dist/*", "!dist/.gitkeep", ""].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(gameDir, ".gitignore"),
      ["!export_presets.cfg", "/local-build/", ""].join("\n"),
      "utf8",
    );

    expect(findGitWorktreeRoot(gameDir)).toBe(repoRoot);
    expect(findGitWorktreeRoot(outerDir)).toBeNull();

    // `../../build/tic-tac-toe/web` resolves to `<repoRoot>/build/tic-tac-toe/web`, matched by `/build/`
    expect(
      evaluateExportDirGitIgnore(repoRoot, join(repoRoot, "build", "tic-tac-toe", "web")),
    ).toEqual({
      insideWorktree: true,
      worktreeRelativePath: "build/tic-tac-toe/web",
      ignored: true,
    });

    // Anchored `/build/` at repo root does NOT ignore `<repoRoot>/games/tic-tac-toe/build/web`
    expect(evaluateExportDirGitIgnore(repoRoot, join(gameDir, "build", "web"))).toEqual({
      insideWorktree: true,
      worktreeRelativePath: "games/tic-tac-toe/build/web",
      ignored: false,
    });

    // Anchored `/local-build/` inside `games/tic-tac-toe/.gitignore` ignores `games/tic-tac-toe/local-build/web`
    expect(evaluateExportDirGitIgnore(repoRoot, join(gameDir, "local-build", "web")).ignored).toBe(
      true,
    );

    // `dist/*` + `!dist/.gitkeep` ignores `.wasm` and `.pck` artifacts inside `dist`
    expect(evaluateExportDirGitIgnore(repoRoot, join(repoRoot, "dist")).ignored).toBe(true);

    // Nested `!export_presets.cfg` overrides root `export_presets.cfg`
    expect(
      evaluateGitIgnore(repoRoot, join(repoRoot, "export_presets.cfg"), { isDirectory: false })
        .ignored,
    ).toBe(true);
    expect(
      evaluateGitIgnore(repoRoot, join(gameDir, "export_presets.cfg"), { isDirectory: false })
        .ignored,
    ).toBe(false);

    // `.git/info/exclude` is respected
    expect(evaluateExportDirGitIgnore(repoRoot, join(gameDir, "local-only", "web")).ignored).toBe(
      true,
    );

    // Out-of-worktree directory is marked `insideWorktree: false`
    expect(evaluateExportDirGitIgnore(repoRoot, join(outerDir, "external-web"))).toEqual({
      insideWorktree: false,
      ignored: false,
    });

    // Linked git worktree where `.git` is a file pointing to a separate gitdir + commondir
    const linkedWorktree = join(outerDir, "linked-worktree");
    const fakeCommonGitDir = join(outerDir, "common-git");
    const fakeWorktreeGitDir = join(fakeCommonGitDir, "worktrees", "linked");
    mkdirSync(linkedWorktree, { recursive: true });
    mkdirSync(join(fakeCommonGitDir, "info"), { recursive: true });
    mkdirSync(fakeWorktreeGitDir, { recursive: true });
    writeFileSync(join(fakeCommonGitDir, "info", "exclude"), "shared-build/\n", "utf8");
    writeFileSync(join(fakeWorktreeGitDir, "commondir"), "../..\n", "utf8");
    writeFileSync(join(linkedWorktree, ".git"), `gitdir: ${fakeWorktreeGitDir}\n`, "utf8");

    expect(findGitWorktreeRoot(linkedWorktree)).toBe(linkedWorktree);
    expect(
      evaluateExportDirGitIgnore(linkedWorktree, join(linkedWorktree, "shared-build", "web"))
        .ignored,
    ).toBe(true);
  });
});
