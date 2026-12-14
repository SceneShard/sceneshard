import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/loader.js";
import { defineConfig, slugifyProjectName, validateConfig } from "../src/config/schema.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sceneshard-config-test-"));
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

describe("defineConfig & slugifyProjectName", () => {
  it("returns the exact config object from defineConfig", () => {
    const input = {
      project: { name: "Starlight Drift", slug: "starlight-drift" },
      web: { preset: "Web", exportDir: "build/web", godotVersion: "4.4" },
      hosting: { mode: "hosted" as const },
      preview: { host: "127.0.0.1", port: 8080, coopCoep: true },
    };
    expect(defineConfig(input)).toBe(input);
  });

  it("slugifies Unicode and punctuated Godot project names into valid DNS labels", () => {
    expect(slugifyProjectName("Starlight Drift!")).toBe("starlight-drift");
    expect(slugifyProjectName("Café Racer: 2026")).toBe("cafe-racer-2026");
    expect(slugifyProjectName("   ---   ")).toBe("godot-game");
    expect(slugifyProjectName("A".repeat(80)).length).toBeLessThanOrEqual(63);
  });
});

describe("validateConfig", () => {
  it("accepts a complete valid hosted config with no issues", () => {
    const result = validateConfig({
      project: { name: "Space Blaster", slug: "space-blaster" },
      web: { preset: "Web", exportDir: "build/web", godotVersion: "4.4.1" },
      hosting: { mode: "hosted", domain: "play.example.com" },
      preview: { host: "127.0.0.1", port: 8080, coopCoep: true },
    });

    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.config?.project.name).toBe("Space Blaster");
  });

  it("accepts a config with hosting.domain without mode and allows omitting hosting entirely", () => {
    const withDomainOnly = validateConfig({
      project: { name: "Space Blaster" },
      web: { exportDir: "dist/web" },
      hosting: {
        domain: "play.example.com",
      },
    });

    expect(withDomainOnly.valid).toBe(true);
    expect(withDomainOnly.issues).toEqual([]);

    const withoutHosting = validateConfig({
      project: { name: "Desktop Companion" },
      web: { exportDir: "build/web" },
    });

    expect(withoutHosting.valid).toBe(true);
    expect(withoutHosting.issues).toEqual([]);
  });

  it("rejects legacy BYOC hosting mode and hosting.accountId with actionable migration errors", () => {
    const legacyByoc = validateConfig({
      project: { name: "Space Blaster" },
      web: { exportDir: "dist/web" },
      hosting: {
        mode: "byoc",
        domain: "play.example.com",
        accountId: "0123456789abcdef0123456789abcdef",
      },
    });

    expect(legacyByoc.valid).toBe(false);
    expect(legacyByoc.issues.filter((i) => i.severity === "warning")).toEqual([]);

    const modeError = legacyByoc.issues.find((i) => i.path === "hosting.mode");
    expect(modeError?.severity).toBe("error");
    expect(modeError?.message).toContain("SceneShard Cloud");
    expect(modeError?.message).toMatch(/standard Godot Web build/i);

    const accountIdError = legacyByoc.issues.find((i) => i.path === "hosting.accountId");
    expect(accountIdError?.severity).toBe("error");
    expect(accountIdError?.message).toContain("SceneShard Cloud");
    expect(accountIdError?.message).toMatch(/standard Godot Web build/i);

    const hostedWithAccountId = validateConfig({
      project: { name: "Legacy Game" },
      web: { exportDir: "build/web" },
      hosting: { mode: "hosted", accountId: "abc123" },
    });

    expect(hostedWithAccountId.valid).toBe(false);
    expect(hostedWithAccountId.issues).toHaveLength(1);
    expect(hostedWithAccountId.issues[0]?.severity).toBe("error");
    expect(hostedWithAccountId.issues[0]?.path).toBe("hosting.accountId");
  });

  it("rejects non-object root values", () => {
    const result = validateConfig(null);
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.path).toBe("$");
  });

  it("reports field-level errors for invalid fields", () => {
    const result = validateConfig({
      project: { name: "", slug: "Invalid_Slug!" },
      web: { exportDir: "", preset: "  ", godotVersion: "not-a-version" },
      hosting: { mode: "self-hosted", domain: "https://bad.example.com/path", accountId: "" },
      preview: { port: 70000, host: "", coopCoep: "yes" },
    });

    expect(result.valid).toBe(false);
    const errorPaths = result.issues.filter((i) => i.severity === "error").map((i) => i.path);
    expect(errorPaths).toEqual(
      expect.arrayContaining([
        "project.name",
        "project.slug",
        "web.exportDir",
        "web.preset",
        "web.godotVersion",
        "hosting.mode",
        "hosting.domain",
        "hosting.accountId",
        "preview.port",
        "preview.host",
        "preview.coopCoep",
      ]),
    );
  });

  it("emits warnings for unknown keys and Godot 3 version", () => {
    const result = validateConfig({
      project: { name: "Legacy Game" },
      web: { exportDir: "build/web", godotVersion: "3.5" },
      hosting: { mode: "hosted", extraHostingKey: true },
      extraTopLevel: true,
    });

    expect(result.valid).toBe(true);
    const warnings = result.issues.filter((i) => i.severity === "warning");
    expect(warnings.map((w) => w.path)).toEqual(
      expect.arrayContaining(["extraTopLevel", "web.godotVersion", "hosting.extraHostingKey"]),
    );
  });
});

describe("loadConfig", () => {
  it("loads a TypeScript sceneshard.config.ts importing defineConfig from sceneshard with no node_modules", async () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "sceneshard.config.ts"),
      [
        'import { defineConfig, type SceneShardConfig } from "sceneshard";',
        "",
        "const port: number = 9090;",
        "const cfg: SceneShardConfig = defineConfig({",
        '  project: { name: "No Node Modules Game", slug: "no-node-modules" },',
        '  web: { preset: "Web", exportDir: "build/web", godotVersion: "4.4" },',
        '  hosting: { mode: "hosted" },',
        "  preview: { port, coopCoep: true },",
        "});",
        "export default cfg;",
        "",
      ].join("\n"),
      "utf8",
    );

    const loaded = await loadConfig(dir);
    expect(loaded).not.toBeNull();
    expect(loaded?.validation.valid).toBe(true);
    expect(loaded?.config?.project.name).toBe("No Node Modules Game");
    expect(loaded?.config?.preview?.port).toBe(9090);
  });

  it("returns null when no config file exists and none was explicitly requested", async () => {
    const dir = makeTempDir();
    const loaded = await loadConfig(dir);
    expect(loaded).toBeNull();
  });

  it("throws when an explicit config path does not exist", async () => {
    const dir = makeTempDir();
    await expect(loadConfig(dir, "missing.config.ts")).rejects.toThrow(
      /Configuration file not found/,
    );
  });

  it("returns validation errors when loaded config has invalid fields", async () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "sceneshard.config.ts"),
      `export default { project: { name: "" }, web: { exportDir: "build/web" } };\n`,
      "utf8",
    );

    const loaded = await loadConfig(dir);
    expect(loaded).not.toBeNull();
    expect(loaded?.validation.valid).toBe(false);
    expect(loaded?.config).toBeUndefined();
  });
});
