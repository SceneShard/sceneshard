# Changelog

All notable changes to `@sceneshard/protocol` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.0.1] - 2026-12-18

### Added

- Initial open-source client protocol package (`MIT OR Apache-2.0`, zero runtime dependencies) coupled to `addons/sceneshard/` via `PROTOCOL_WIRE_VERSION` (`"0.1.0-pre.1"`).
- `ShardRole` session capability roles (`developer`, `qa`, `playtester`, `player`) and privilege ordering helpers.
- `EnvClosure` session environment schema, runtime validator (`validateEnvClosure` with sensitive-key hygiene checks), and deterministic `canonicalizeJson` / `serializeCanonicalEnvClosure` serializer.
- Client ↔ room `Pre-1.0` wire framing schemas and JSON codecs (`client.hello`, `client.action`, `client.ping`, `room.welcome`, `room.iframe`, `room.pframe`, `room.env_patch`, `room.pong`, `room.error`).
- `.repro.jsonl` NDJSON replay and input-tape record schemas (`header`, `iframe`, `pframe`, `input`, `env_patch`, `assert`), `parseReplayTapeNdjson`, `serializeReplayTapeNdjson`, and `findNearestIframe` seek lookup.
