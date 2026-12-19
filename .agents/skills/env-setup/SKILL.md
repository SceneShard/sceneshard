---

name: env-setup
description: Bootstrap and verify pinned headless Godot 4.8-stable and Web-only export templates (via sceneshard templates install HTTP Range extraction) on Linux/macOS machines and remote cloud VMs.
---

# SceneShard Environment Setup

Cloud workspaces automatically run `.agents/environment.json` (`pnpm install --frozen-lockfile && pnpm build`) on boot so workspace dependencies and `packages/cli/dist/cli.js` are ready immediately without downloading the Godot engine binary when only editing TypeScript packages.

When working on `packages/godot-addon`, headless Godot verification, or Web export tasks, run `scripts/setup-godot.sh` on demand to idempotently install headless `Godot 4.8-stable` and Web-only export templates.

## Pinned Godot Toolchain

| Component                      | Version                                                                                      | Default Location                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Godot (headless)**           | `4.8-stable`                                                                                 | `~/.local/bin/godot` (`godot4` symlink)                                                                                                |
| **Godot Web Export Templates** | `4.8.stable` (`version.txt`, `web_nothreads_{release,debug}.zip`, `web_{release,debug}.zip`) | `~/.local/share/godot/export_templates/4.8.stable` (Linux) / `~/Library/Application Support/Godot/export_templates/4.8.stable` (macOS) |

## Commands

Install (or verify already-installed) headless Godot 4.8-stable and Web export templates:

```bash
./scripts/setup-godot.sh --verify
```

Ensure `~/.local/bin` is on `PATH` in the current shell:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

Install Web-only export templates directly via the CLI (fetches ~19 MiB for `nothreads` or ~39 MiB for `threads` via HTTP `Range` instead of the ~1.35 GB monolithic `.tpz`):

```bash
node packages/cli/dist/cli.js templates install
node packages/cli/dist/cli.js templates install --version 4.8-stable --variant threads
```
