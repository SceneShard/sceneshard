# Agent & Repository Conventions

This document captures repository-wide conventions for contributors and coding agents working in `SceneShard/sceneshard`.

## Public Commit & Pull Request Hygiene

- Keep commit messages and pull request descriptions self-contained and understandable to public contributors.
- Do not include private issue-tracker URLs or internal-only workspace references in public commits, PR titles, or PR descriptions.
- Use each contributor's own Git author identity (never hardcode a maintainer's name or email in repository scripts or instructions).

## Public Scope & Client-Boundary Hygiene

- Keep all code, schemas, types, docstrings, comments, test fixtures, and documentation in this repository strictly scoped to local developer tooling (`packages/cli`), the Godot 4 client plugin (`packages/godot-addon`), and client-observable wire and local test-tape contracts (`packages/protocol`).
- Do not add speculative or unimplemented protocol fields, server-internal storage or orchestration schemas, or backend infrastructure details to public packages, JSDocs, or sample fixtures.
- When your session has access to external issue trackers, design notes, or other repositories, treat internal architecture and unshipped roadmap details as confidential context: translate requirements into minimal, self-contained client/CLI interfaces without echoing internal terminology, service names, or server-side implementation details.

## Licensing & Packaging Hygiene

- All code in `SceneShard/sceneshard` is dual-licensed `MIT OR Apache-2.0` (at the user's option).
- Copyright notices currently use `Copyright (c) 2026 Andrew Parker`.
- Every published npm package (`sceneshard` and future `@sceneshard/*` packages) must:
  - Set `"license": "MIT OR Apache-2.0"`.
  - Bundle `LICENSE-MIT` and `LICENSE-APACHE` in `"files"` (kept identical to the root license files).
  - Set exact HTTPS repository metadata (`"type": "git"`, `"url": "https://github.com/SceneShard/sceneshard.git"`, `"directory": "packages/<name>"`) so npm OIDC Trusted Publishing provenance checks succeed.
- Never add an `ss` binary alias for `sceneshard` (collides with Linux `ss`).
- Respect Godot Foundation trademark rules: never put "Godot" in the primary brand name; keep positioning as _"Edge hosting, streamed assets, and serverless multiplayer for Godot."_

## npm OIDC Trusted Publishing & Scoped `@sceneshard/*` Onboarding

Automated releases stage packages via GitHub Actions OIDC Trusted Publishing (`.github/workflows/release.yml`, Node 24 / `npm >= 11.15.0`, `npm-publish` GitHub Environment with Required Reviewer approval + `npm stage publish --provenance --access public`) with cryptographic provenance, zero stored `NPM_TOKEN` secrets, and explicit maintainer passkey 2FA approval on npm (`npm stage approve` or `npmjs.com` **Staged Packages**). `workflow_dispatch` runs with `dry_run: true` execute solely in the non-environment `preflight` job (`npm pack --dry-run`) without requesting an `npm-publish` OIDC token or approval prompt:

- **Release tag conventions (`release: [published]`, `v[0-9]*` and `*-v[0-9]*` tag creation restricted to Repository Admins):**
  - Unscoped `sceneshard` CLI (`packages/cli`): tag `v<version>` (e.g. `v0.0.3`).
  - Public scoped `@sceneshard/<slug>` packages (`packages/<slug>`, e.g. `packages/protocol` -> `@sceneshard/protocol`): tag `<slug>-v<version>` (e.g. `protocol-v0.0.1`).
- **New public `@sceneshard/<slug>` package bootstrap (one-time per new package):**
  1. Ship real initial package functionality (no empty placeholder packages) with dual-license & provenance metadata verified by `node scripts/resolve-release-target.mjs`.
  2. Run a one-time manual passkey-authenticated initial publish (`npm login`, then `cd packages/<slug> && npm publish --access public` — omit `--provenance` locally, since Sigstore provenance requires CI OIDC).
  3. Grant `@sceneshard:developers` `read-write` access (`npm access grant read-write sceneshard:developers @sceneshard/<slug>`).
  4. Attach **GitHub Actions OIDC Trusted Publishing** at `https://www.npmjs.com/package/@sceneshard/<slug>/access` (Owner: `SceneShard`, Repository: `sceneshard`, Workflow: `release.yml`, Environment: `npm-publish`, Allowed actions: **`npm stage publish` only** — leave `npm publish` and `npm dist-tag` unchecked) and disallow static token publishing.
  5. Run `npm logout` locally; publish all subsequent versions via `<slug>-v<version>` GitHub Releases (approving the `npm-publish` environment run on GitHub and approving the staged tarball via passkey 2FA on `npmjs.com` or `npm stage approve <stage-id>`).

## Environment Bootstrap & Verification Before Pushing

Cloud workspaces automatically run `.agents/environment.json` (`pnpm install --frozen-lockfile && pnpm build`) on boot. Headless `Godot 4.8-stable` and Web-only export templates (`sceneshard templates install` via HTTP `Range`) are installed on demand when working on Godot addon or Web export tasks (see `.agents/skills/env-setup/SKILL.md`):

```bash
./scripts/setup-godot.sh --verify
```

Run the full local verification pipeline before opening or updating a PR:

```bash
pnpm check
pnpm typecheck
pnpm build
pnpm test
pnpm pack:cli
pnpm pack:protocol
```
