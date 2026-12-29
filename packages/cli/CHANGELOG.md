# Changelog

All notable changes to the `sceneshard` CLI will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.0.4] - 2026-12-28

### Added

- Git-worktree-root hierarchical `.gitignore` evaluation (`findGitWorktreeRoot`, `evaluateGitIgnore`, `evaluateExportDirGitIgnore`) across `sceneshard init` and `sceneshard doctor` to warn when `web.exportDir` is unignored and emit an informational note when `export_presets.cfg` is gitignored (explaining headless CI exports vs. keeping platform signing secrets out of Git).
- Non-blocking `[INFO]` diagnostic in `sceneshard doctor` (`web.exclude-filter`) when common dev/test directories (`tests/`, `test/`, `addons/gut/`, `addons/gdUnit4/`, `benchmarks/`) exist without `.gdignore` and are not covered by `exclude_filter` in `export_presets.cfg`.
- Zero-`package.json` tip in `sceneshard init` output noting direct execution via `npx sceneshard` and optional `npm i -D sceneshard` installation for IDE TypeScript autocomplete and type-checking.
- TTY-aware ANSI bold and color styling for `[PASS]`, `[WARN]`, `[FAIL]`, and `[INFO]` diagnostic badges (honoring `NO_COLOR`, `NODE_DISABLE_COLORS`, `FORCE_COLOR`, and `TERM=dumb`).

### Changed

- Switched automated npm OIDC releases in `.github/workflows/release.yml` to split unprivileged `preflight` tarball validation (`dry_run: true`) from `npm-publish` environment staging (`npm stage publish --provenance --access public`), standardized strictly on `v<version>` and `<slug>-v<version>` release tags.

### Fixed

- Cross-checked detected local Godot binary versions (`parseGodotVersion`) against `project.godot` / `sceneshard.config.ts` (`web.godotVersion`) minor versions and installed Web export template directories, warning on version drift or missing exact template matches and anchoring `sceneshard templates install --version` hints on the project's target minor version.
- Deduplicated discovered Web export template directories via `fs.realpathSync`, formatted entries as `version (path)` in human and `--json` outputs, and clarified `SCENESHARD_GODOT_TEMPLATES_DIR` vs. standard OS `export_templates` diagnostics (`web_release.zip / web_nothreads_release.zip`).
- Anchored `sceneshard doctor` and `sceneshard preview` project resolution (`project.godot`, `export_presets.cfg`, and relative `web.exportDir` paths) to `dirname(configPath)` when `--config` is passed without `--dir`, while preserving caller-relative positional `sceneshard preview [dir]` targets.
- Updated `sceneshard doctor` missing-export remediation hint to `mkdir -p <exportDir> && godot --headless --export-release "<preset>"`.
- Returned `204 No Content` for `GET`/`HEAD /favicon.ico` in `sceneshard preview` when no `favicon.ico` exists on disk, eliminating browser fallback `404` log noise without aliasing `<export_name>.icon.png`.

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
