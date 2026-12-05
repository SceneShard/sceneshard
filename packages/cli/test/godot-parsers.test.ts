import { describe, expect, it } from "vitest";
import {
  parseExportPresets,
  requiresCrossOriginIsolation,
  resolveExportDirFromPath,
  selectWebPreset,
} from "../src/godot/export-presets.js";
import { parseGodotIni, parseGodotValue } from "../src/godot/ini.js";
import { parseProjectGodot } from "../src/godot/project.js";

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
});
