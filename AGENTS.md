# Agent & Repository Conventions

This document captures repository-wide conventions for contributors and coding agents working in `SceneShard/sceneshard`.

## Public Commit & Pull Request Hygiene

- Keep commit messages and pull request descriptions self-contained and understandable to public contributors.
- Do not include private issue-tracker URLs or internal-only workspace references in public commits, PR titles, or PR descriptions.
- Use each contributor's own Git author identity (never hardcode a maintainer's name or email in repository scripts or instructions).

## Licensing & Packaging Hygiene

- All code in `SceneShard/sceneshard` is dual-licensed `MIT OR Apache-2.0` (at the user's option).
- Copyright notices currently use `Copyright (c) 2026 Andrew Parker`.
- Every published npm package (`sceneshard` and future `@sceneshard/*` packages) must:
  - Set `"license": "MIT OR Apache-2.0"`.
  - Bundle `LICENSE-MIT` and `LICENSE-APACHE` in `"files"` (kept identical to the root license files).
  - Set exact HTTPS repository metadata (`"type": "git"`, `"url": "https://github.com/SceneShard/sceneshard.git"`, `"directory": "packages/<name>"`) so npm OIDC Trusted Publishing provenance checks succeed.
- Never add an `ss` binary alias for `sceneshard` (collides with Linux `ss`).
- Respect Godot Foundation trademark rules: never put "Godot" in the primary brand name; keep positioning as _"Edge hosting, streamed assets, and serverless multiplayer for Godot."_

## Verification Before Pushing

Run the full local verification pipeline before opening or updating a PR:

```bash
pnpm check
pnpm typecheck
pnpm build
pnpm test
pnpm pack:cli
```
