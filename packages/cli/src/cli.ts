#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { formatDoctorReport, runDoctor, shouldColorizeOutput } from "./commands/doctor.js";
import { formatInitReport, runInit } from "./commands/init.js";
import { startPreviewCommand } from "./commands/preview.js";
import {
  DEFAULT_GODOT_TEMPLATE_VERSION,
  formatTemplatesInstallReport,
  installGodotWebTemplates,
  parseWebTemplateVariant,
} from "./commands/templates.js";
import { getCliVersion } from "./version.js";

const ROOT_HELP = `sceneshard v${getCliVersion()} — Edge hosting, streamed assets, and serverless multiplayer for Godot.

Usage:
  sceneshard <command> [options]

Commands:
  init               Detect project.godot & export_presets.cfg and scaffold sceneshard.config.ts
  doctor             Validate project.godot, sceneshard.config.ts, Web export presets & toolchain
  preview [dir]      Start a local COOP/COEP HTTP preview server for exported Godot 4 Web builds
  templates install  Install Web-only Godot 4 export templates via HTTP Range extraction

Global options:
  -h, --help         Show help
  -v, --version      Show CLI version

Run \`sceneshard <command> --help\` for command-specific options.`;

const INIT_HELP = `Usage: sceneshard init [options]

Detect project.godot and export_presets.cfg and scaffold a typed sceneshard.config.ts.

Options:
  --dir <path>           Godot project root directory (default: current directory)
  --preset <name>        Web export preset name override
  --export-dir <path>    Web export output directory override
  --force                Overwrite an existing sceneshard.config.ts
  -h, --help             Show this help`;

const DOCTOR_HELP = `Usage: sceneshard doctor [options]

Validate project.godot, sceneshard.config.ts, Godot 4 Web export presets, and local toolchain.

Options:
  --dir <path>           Godot project root directory (default: dirname(--config) or current directory)
  --config <path>        Explicit path to sceneshard.config.ts
  --json                 Output machine-readable JSON diagnostics
  -h, --help             Show this help`;

const PREVIEW_HELP = `Usage: sceneshard preview [dir] [options]

Serve an exported Godot 4 Web build locally with COOP/COEP headers for SharedArrayBuffer support.

Arguments:
  [dir]                  Optional directory to serve (falls back to sceneshard.config.ts or export_presets.cfg)

Options:
  --dir <path>           Project directory used to resolve config/presets (default: dirname(--config) or current directory)
  --config <path>        Explicit path to sceneshard.config.ts
  --port <number>        Port to listen on (default: 8080; 0 picks an ephemeral port)
  --host <host>          Host interface to bind (default: 127.0.0.1)
  --no-coop-coep         Disable Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy headers
  --coop-coep            Explicitly enable COOP/COEP headers (overrides config)
  --open                 Open the preview URL in the default browser
  -h, --help             Show this help`;

const TEMPLATES_HELP = `Usage: sceneshard templates <subcommand> [options]

Subcommands:
  install                Download and verify Web-only Godot 4 export templates via HTTP Range

Run \`sceneshard templates install --help\` for installer options.`;

const TEMPLATES_INSTALL_HELP = `Usage: sceneshard templates install [options]

Download and CRC32-verify Web-only Godot 4 export templates via HTTP Range extraction
(fetching ~19 MiB instead of the ~1.35 GB monolithic .tpz archive).

Options:
  --version <tag>        Godot release tag (default: ${DEFAULT_GODOT_TEMPLATE_VERSION})
  --variant <variant>    nothreads | threads | dlink | all (default: nothreads)
  --dest <dir>           Override destination export_templates/<version> directory
  --url <url>            Override .tpz archive download URL
  --sha512 <hex>         Expected SHA-512 of full .tpz for non-Range fallback (pinned for 4.8-stable)
  --force                Re-download and overwrite existing files even if CRC32 matches
  --json                 Output machine-readable JSON result
  -h, --help             Show this help`;

function parsePortOption(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --port value "${raw}". Expected an integer between 0 and 65535.`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port value "${raw}". Expected an integer between 0 and 65535.`);
  }
  return port;
}

export async function runCli(argv: string[]): Promise<number> {
  const first = argv[0];

  if (!first || first === "-h" || first === "--help" || first === "help") {
    console.log(ROOT_HELP);
    return 0;
  }

  if (first === "-v" || first === "--version") {
    console.log(getCliVersion());
    return 0;
  }

  const subArgs = argv.slice(1);

  switch (first) {
    case "init": {
      const parsed = parseArgs({
        args: subArgs,
        strict: true,
        allowPositionals: false,
        options: {
          dir: { type: "string" },
          preset: { type: "string" },
          "export-dir": { type: "string" },
          force: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });

      if (parsed.values.help) {
        console.log(INIT_HELP);
        return 0;
      }

      const result = runInit({
        ...(parsed.values.dir ? { cwd: parsed.values.dir } : {}),
        ...(parsed.values.preset ? { preset: parsed.values.preset } : {}),
        ...(parsed.values["export-dir"] ? { exportDir: parsed.values["export-dir"] } : {}),
        force: parsed.values.force,
      });

      console.log(formatInitReport(result));
      return 0;
    }

    case "doctor": {
      const parsed = parseArgs({
        args: subArgs,
        strict: true,
        allowPositionals: false,
        options: {
          dir: { type: "string" },
          config: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });

      if (parsed.values.help) {
        console.log(DOCTOR_HELP);
        return 0;
      }

      const report = await runDoctor({
        ...(parsed.values.dir ? { cwd: parsed.values.dir } : {}),
        ...(parsed.values.config ? { configFile: parsed.values.config } : {}),
      });

      if (parsed.values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatDoctorReport(report, { color: shouldColorizeOutput() }));
      }

      return report.ok ? 0 : 1;
    }

    case "preview": {
      const parsed = parseArgs({
        args: subArgs,
        strict: true,
        allowPositionals: true,
        options: {
          dir: { type: "string" },
          config: { type: "string" },
          port: { type: "string", short: "p" },
          host: { type: "string" },
          "no-coop-coep": { type: "boolean", default: false },
          "coop-coep": { type: "boolean", default: false },
          open: { type: "boolean", short: "o", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });

      if (parsed.values.help) {
        console.log(PREVIEW_HELP);
        return 0;
      }

      if (parsed.positionals.length > 1) {
        throw new Error(
          `Expected at most one directory argument, received ${parsed.positionals.length}.`,
        );
      }

      if (parsed.values["no-coop-coep"] && parsed.values["coop-coep"]) {
        throw new Error("Cannot pass both --coop-coep and --no-coop-coep.");
      }

      const coopCoep = parsed.values["no-coop-coep"]
        ? false
        : parsed.values["coop-coep"]
          ? true
          : undefined;
      const port = parsed.values.port ? parsePortOption(parsed.values.port) : undefined;
      const targetDir = parsed.positionals[0];

      const started = await startPreviewCommand({
        ...(targetDir ? { targetDir } : {}),
        ...(parsed.values.dir ? { cwd: parsed.values.dir } : {}),
        ...(parsed.values.config ? { configFile: parsed.values.config } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(parsed.values.host ? { host: parsed.values.host } : {}),
        ...(coopCoep !== undefined ? { coopCoep } : {}),
        open: parsed.values.open,
      });

      await new Promise<void>((resolveShutdown) => {
        let closing = false;
        const shutdown = () => {
          if (closing) {
            return;
          }
          closing = true;
          process.off("SIGINT", shutdown);
          process.off("SIGTERM", shutdown);
          void started.server.close().finally(() => resolveShutdown());
        };
        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
      });

      return 0;
    }

    case "templates": {
      const subcommand = subArgs[0];
      if (!subcommand || subcommand === "-h" || subcommand === "--help" || subcommand === "help") {
        console.log(TEMPLATES_HELP);
        return 0;
      }

      if (subcommand !== "install") {
        console.error(`Unknown templates subcommand: "${subcommand}"\n`);
        console.error(TEMPLATES_HELP);
        return 1;
      }

      const parsed = parseArgs({
        args: subArgs.slice(1),
        strict: true,
        allowPositionals: false,
        options: {
          version: { type: "string" },
          variant: { type: "string" },
          dest: { type: "string" },
          url: { type: "string" },
          sha512: { type: "string" },
          force: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });

      if (parsed.values.help) {
        console.log(TEMPLATES_INSTALL_HELP);
        return 0;
      }

      const variant = parsed.values.variant
        ? parseWebTemplateVariant(parsed.values.variant)
        : undefined;

      const result = await installGodotWebTemplates({
        ...(parsed.values.version ? { version: parsed.values.version } : {}),
        ...(variant ? { variant } : {}),
        ...(parsed.values.dest ? { destDir: parsed.values.dest } : {}),
        ...(parsed.values.url ? { url: parsed.values.url } : {}),
        ...(parsed.values.sha512 ? { sha512: parsed.values.sha512 } : {}),
        force: parsed.values.force,
      });

      if (parsed.values.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(formatTemplatesInstallReport(result));
      }

      return 0;
    }

    default: {
      console.error(`Unknown command: "${first}"\n`);
      console.error(ROOT_HELP);
      return 1;
    }
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Error: ${message}`);
      process.exitCode = 1;
    });
}
