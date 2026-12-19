# SceneShard

[![npm version](https://img.shields.io/npm/v/sceneshard.svg)](https://www.npmjs.com/package/sceneshard)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

**Edge hosting, streamed assets, and serverless multiplayer for Godot.**

SceneShard provides open-source local tooling and a Godot 4 client SDK (`MIT OR Apache-2.0`)—from zero-config local cross-origin isolated Web previews and standard-export portability locally to managed edge asset streaming, PR previews, and serverless multiplayer on SceneShard Cloud.

## Packages

| Package                                        | Description                                                                                                                           | Changelog                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [`sceneshard`](./packages/cli)                 | Standalone CLI (`init`, `doctor`, `templates install`, local COOP/COEP `preview` server) & `defineConfig` SDK for Godot 4 Web exports | [`CHANGELOG.md`](./packages/cli/CHANGELOG.md)      |
| [`@sceneshard/protocol`](./packages/protocol)  | Open `Pre-1.0` client wire framing, `EnvClosure` schemas, and `.repro.jsonl` replay / input-tape codecs                               | [`CHANGELOG.md`](./packages/protocol/CHANGELOG.md) |
| [`addons/sceneshard/`](./packages/godot-addon) | Open-source Godot 4 client plugin (`ShardContext`, `ShardClient`, `ShardSynchronizer`, `ShardReplayPlayer`, test runner)              | —                                                  |

## Quick Start (`sceneshard` CLI)

Require **Node.js >= 22.15.0**.

```bash
# 1. Detect project.godot & export_presets.cfg and scaffold sceneshard.config.ts
npx sceneshard init

# 2. Install Web-only Godot 4 export templates (~19 MiB via HTTP Range instead of ~1.35 GB .tpz)
npx sceneshard templates install

# 3. Check Godot 4 Web export configuration & local toolchain
npx sceneshard doctor

# 4. Preview an exported Godot 4 Web build locally with COOP/COEP headers
npx sceneshard preview
```

Why `sceneshard preview`? Threaded and GDExtension Godot 4 Web exports require `SharedArrayBuffer`, which browsers only enable under cross-origin isolation (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`). `sceneshard preview` serves exported Godot 4 Web builds locally with COOP/COEP headers, accurate `application/wasm` / `.pck` MIME types, and `Cache-Control: no-store` out of the box—replacing manual `serve.py` workarounds. Pass `--no-coop-coep` when testing non-isolated hosting targets.

### Typed Config (`sceneshard.config.ts`)

```ts
import { defineConfig } from "sceneshard";

export default defineConfig({
  project: {
    name: "My Godot Game",
    slug: "my-godot-game",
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

## Development

```bash
pnpm install        # Install workspace dependencies
pnpm check          # Biome lint & format checks
pnpm typecheck      # TypeScript type-checking
pnpm build          # Build packages
pnpm test           # Run Vitest unit & integration tests
pnpm pack:cli       # Dry-run npm tarball inspection
```

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for contributor guidelines and [`SECURITY.md`](./SECURITY.md) for reporting vulnerabilities.

## License

Dual-licensed under either of:

- **MIT License** ([`LICENSE-MIT`](./LICENSE-MIT))
- **Apache License, Version 2.0** ([`LICENSE-APACHE`](./LICENSE-APACHE))

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
