# Changelog

All notable changes to the `sceneshard` CLI will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.0.3] - 2026-12-18

### Added

- `sceneshard templates install` command and programmatic `installGodotWebTemplates()` SDK to fetch Web-only Godot 4 export templates via HTTP `Range` ZIP Central Directory extraction (~19 MiB for default `nothreads` or ~39 MiB for `threads` instead of the ~1.35 GB monolithic `.tpz` archive).
- Presigned-URL-safe 1-byte `GET` (`Range: bytes=0-0`) probing, trailing `65,578`-byte tail-buffer Central Directory reuse, ZIP64 EOCD and `0x0001` extra-field support, per-entry uncompressed byte-length and CRC32 verification, idempotent skipping, atomic temp-file replacement, and immediate `200` stream abort with streaming SHA-512-verified full `.tpz` fallback (pinned automatically for `4.8-stable`).
- Updated `sceneshard doctor` Web export template remediation hint to recommend `sceneshard templates install`.

## [0.0.2] - 2026-12-05

### Added

- Bundled `CHANGELOG.md` in published npm tarballs.
- Automated npm OIDC Trusted Publishing with Sigstore provenance via GitHub Actions (`release.yml`).

### Fixed

- Removed redundant `.side.wasm` key in MIME lookup (`extname()` already maps `.side.wasm` to `.wasm` → `application/wasm`).
- Updated packaging tests to validate `package.json` version dynamically against `sceneshard --version`.

## [0.0.1] - 2026-12-05

### Added

- Initial standalone release of the `sceneshard` CLI and `defineConfig` SDK for Godot 4 Web exports (zero runtime dependencies, dual-licensed `MIT OR Apache-2.0`).
- `defineConfig()`, typed `SceneShardConfig`, runtime `validateConfig()`, and native TypeScript `sceneshard.config.ts` loader.
- `sceneshard init` to parse `project.godot` and `export_presets.cfg` and scaffold `sceneshard.config.ts`.
- `sceneshard doctor` (with `--json`) to validate `project.godot`, `sceneshard.config.ts`, Godot 4 Web export presets (`export_path`, `variant/thread_support`, `variant/extensions_support`), and local toolchain (`node`, `godot`/`godot4` & Web export templates, `cf`/`wrangler`).
- `sceneshard preview [dir]` zero-dependency local HTTP preview server with `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp` (`--no-coop-coep` opt-out), accurate Godot MIME types (`application/wasm`, `.pck`, `.js`, `.json`, `.svg`), `Cache-Control: no-store`, and path-traversal/symlink-escape protection.
