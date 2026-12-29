# `sceneshard`

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

Zero-dependency CLI, config SDK, and local COOP/COEP preview server for **Godot 4 Web** exports — part of [SceneShard](https://sceneshard.dev).

## Installation

Run directly with `npx` (requires **Node.js >= 22.15.0**):

```bash
npx sceneshard --help
```

Or install as a dev dependency:

```bash
pnpm add -D sceneshard
# or
npm install --save-dev sceneshard
```

## Commands

### `sceneshard init`

Detects and parses `project.godot` and `export_presets.cfg` in your Godot 4 project and scaffolds a typed `sceneshard.config.ts`. Runs directly via `npx sceneshard` with zero `package.json` required (installing `sceneshard` as a devDependency is optional if you want IDE TypeScript autocomplete).

```bash
sceneshard init
sceneshard init --dir ./my-game --export-dir build/web --force
```

### `sceneshard doctor`

Validates your Godot 4 project and Web export readiness:

- Parses and validates `project.godot` (Godot 4 `config_version=5`, project name, features) and `sceneshard.config.ts`.
- Inspects `export_presets.cfg` for real Godot 4 Web misconfigurations (missing Web preset, unconfigured `export_path`, `variant/thread_support` and `variant/extensions_support` cross-origin isolation requirements, uncovered dev/test directories in `exclude_filter`, and Git `.gitignore` hygiene).
- Checks local toolchain availability (`godot`/`godot4` binary & Web export templates, `node`, and `cf`/`wrangler`) with actionable remediation hints.

```bash
sceneshard doctor
sceneshard doctor --json
```

### `sceneshard preview [dir]`

Zero-dependency local HTTP preview server for exported Godot 4 Web builds—replacing Godot's manual `platform/web/serve.py` script.

- Resolves directory from `[dir]`, `sceneshard.config.ts` (`web.exportDir`), or `export_presets.cfg` (`export_path`).
- Sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` by default so threaded and GDExtension (`SharedArrayBuffer`) Web builds work out of the box.
- Pass `--no-coop-coep` to test non-isolated hosts.
- Serves accurate MIME types (`application/wasm`, `.pck`, `.js`, `.json`, `.svg`, etc.), `Cache-Control: no-store`, and strict path-traversal protection.

```bash
sceneshard preview
sceneshard preview ./build/web --port 8080 --host 127.0.0.1 --open
sceneshard preview ./build/web --no-coop-coep
```

### `sceneshard templates install`

Downloads and CRC32-verifies Web-only Godot 4 export templates via HTTP `Range` ZIP Central Directory extraction—fetching ~19 MiB (`nothreads`) or ~39 MiB (`threads`) instead of the ~1.35 GB monolithic `.tpz` archive, with automatic streaming SHA-512-verified full-archive fallback when `Range` requests are unsupported.

```bash
sceneshard templates install
sceneshard templates install --version 4.8-stable --variant threads
sceneshard templates install --version 4.8-stable --variant all --dest ./templates/4.8.stable
```

## Config SDK (`defineConfig`)

```ts
import { defineConfig } from "sceneshard";

export default defineConfig({
  project: {
    name: "Starlight Drift",
    slug: "starlight-drift",
  },
  web: {
    preset: "Web",
    exportDir: "build/web",
    godotVersion: "4.4",
  },
  hosting: {
    mode: "hosted",
  },
  preview: {
    host: "127.0.0.1",
    port: 8080,
    coopCoep: true,
  },
});
```

## License

Dual-licensed under either of:

- **MIT License** ([`LICENSE-MIT`](./LICENSE-MIT))
- **Apache License, Version 2.0** ([`LICENSE-APACHE`](./LICENSE-APACHE))

at your option.
