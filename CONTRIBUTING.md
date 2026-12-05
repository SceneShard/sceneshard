# Contributing to SceneShard

Thank you for your interest in contributing to SceneShard!

## Development Setup

### Prerequisites

- **Node.js** `>= 22.15.0` (LTS 22 or 24)
- **pnpm** `12.x` (`corepack enable` or `npm i -g pnpm`)

### Common Commands

```bash
pnpm install        # Install workspace dependencies
pnpm check          # Run Biome lint + format checks
pnpm typecheck      # Type-check all workspace packages
pnpm build          # Build all workspace packages
pnpm test           # Run the Vitest test suite
pnpm pack:cli       # Dry-run npm pack for the sceneshard CLI
```

### Pull Request Guidelines

1. Keep changes focused and well-tested (add or update Vitest coverage for behavior changes).
2. Run `pnpm check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` before opening a PR.
3. Follow the monorepo's dual-license packaging requirements: every published package must declare `"license": "MIT OR Apache-2.0"` and bundle both `LICENSE-MIT` and `LICENSE-APACHE`.
4. Avoid exposing personal email addresses in commit history if you prefer privacy (GitHub provides `@users.noreply.github.com` addresses).

## Licensing of Contributions

SceneShard is dual-licensed under either of:

- **MIT License** ([`LICENSE-MIT`](./LICENSE-MIT))
- **Apache License, Version 2.0** ([`LICENSE-APACHE`](./LICENSE-APACHE))

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
