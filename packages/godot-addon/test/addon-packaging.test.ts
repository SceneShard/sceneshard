import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveReleaseTarget } from "../../../scripts/resolve-release-target.mjs";
import { parseExportPresets, parseGodotIni, parseProjectGodot } from "../../cli/src/index.js";
import {
  PROTOCOL_PACKAGE_VERSION,
  PROTOCOL_WIRE_VERSION,
  parseReplayTapeNdjson,
} from "../../protocol/src/index.js";

const addonPkgDir = resolve(import.meta.dirname, "..");
const addonDir = resolve(addonPkgDir, "addons", "sceneshard");
const repoRoot = resolve(addonPkgDir, "..", "..");

describe("packages/godot-addon (addons/sceneshard/) structure & protocol coupling", () => {
  it("keeps workspace package private with dual-license files bundled inside addons/sceneshard/", () => {
    const pkg = JSON.parse(readFileSync(resolve(addonPkgDir, "package.json"), "utf8")) as {
      name: string;
      private: boolean;
      license: string;
    };
    expect(pkg.name).toBe("@sceneshard/godot-addon");
    expect(pkg.private).toBe(true);
    expect(pkg.license).toBe("MIT OR Apache-2.0");

    expect(() =>
      resolveReleaseTarget({
        repoRoot,
        eventName: "workflow_dispatch",
        packageInput: "packages/godot-addon",
      }),
    ).toThrow(/"private": true/);

    const rootMit = readFileSync(resolve(repoRoot, "LICENSE-MIT"), "utf8");
    const rootApache = readFileSync(resolve(repoRoot, "LICENSE-APACHE"), "utf8");
    expect(readFileSync(resolve(addonDir, "LICENSE-MIT"), "utf8")).toBe(rootMit);
    expect(readFileSync(resolve(addonDir, "LICENSE-APACHE"), "utf8")).toBe(rootApache);
  });

  it("validates plugin.cfg, project.godot, export_presets.cfg, and all Shard* client scripts", () => {
    const pluginCfgRaw = readFileSync(resolve(addonDir, "plugin.cfg"), "utf8");
    const pluginCfg = parseGodotIni(pluginCfgRaw);
    expect(pluginCfg.sections.plugin?.name).toBe("SceneShard");
    expect(pluginCfg.sections.plugin?.version).toBe("0.0.1");
    expect(pluginCfg.sections.plugin?.script).toBe("plugin.gd");
    expect(String(pluginCfg.sections.plugin?.description ?? "")).toContain("MIT OR Apache-2.0");

    const requiredScripts = [
      "plugin.gd",
      "shard_protocol.gd",
      "shard_context.gd",
      "shard_client.gd",
      "shard_synchronizer.gd",
      "shard_checkpoint.gd",
      "shard_signal.gd",
      "shard_replay_player.gd",
      "shard_test_harness.gd",
    ];
    for (const script of requiredScripts) {
      expect(existsSync(resolve(addonDir, script))).toBe(true);
    }

    const project = parseProjectGodot(readFileSync(resolve(addonPkgDir, "project.godot"), "utf8"));
    expect(project.configVersion).toBe(5);
    expect(project.godotVersion).toBe("4.8");

    const presets = parseExportPresets(
      readFileSync(resolve(addonPkgDir, "export_presets.cfg"), "utf8"),
    );
    expect(presets.presets).toHaveLength(1);
    expect(presets.presets[0]?.name).toBe("Web");
    expect(presets.presets[0]?.platform).toBe("Web");
    expect(presets.presets[0]?.exportPath).toBe("build/web/index.html");
  });

  it("couples ShardProtocol GDScript version constants and golden .repro.jsonl fixture to @sceneshard/protocol", () => {
    const gdProtocol = readFileSync(resolve(addonDir, "shard_protocol.gd"), "utf8");
    expect(gdProtocol).toContain(`const PACKAGE_VERSION: String = "${PROTOCOL_PACKAGE_VERSION}"`);
    expect(gdProtocol).toContain(`const WIRE_VERSION: String = "${PROTOCOL_WIRE_VERSION}"`);

    const fixtureNdjson = readFileSync(
      resolve(addonPkgDir, "fixtures", "sample_match.repro.jsonl"),
      "utf8",
    );
    const parsed = parseReplayTapeNdjson(fixtureNdjson);
    expect(parsed.valid).toBe(true);
    expect(parsed.issues).toEqual([]);
    expect(parsed.header?.replayId).toBe("rep_smoke_001");
    expect(parsed.records).toHaveLength(12);
  });
});
