# SceneShard Godot 4 Addon (`addons/sceneshard/`)

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

Open-source Godot 4 client plugin (`addons/sceneshard/`) providing `EnvClosure` session context, client ↔ room `Pre-1.0` wire framing, keyframe/delta property synchronization, state checkpoint hooks, read-only telemetry observation, replay scrubbing, and headless `.repro.jsonl` test execution.

> **Wire Stability (`Pre-1.0`):** `ShardProtocol.WIRE_VERSION` (`"0.1.0-pre.1"`) is version-coupled to [`@sceneshard/protocol`](../protocol).

## Installation in a Godot 4 Project

1. Copy `addons/sceneshard/` into your Godot `4.8+` project's `addons/sceneshard/` directory.
2. In the Godot Editor, open **Project → Project Settings → Plugins** and enable **SceneShard**.

_(When publishing to the Godot Asset Library's single-select license dropdown, select `MIT` and note in the description that `addons/sceneshard/` is dual-licensed `MIT OR Apache-2.0` at the user's option, bundling both `LICENSE-MIT` and `LICENSE-APACHE`.)_

## Client Addon Components (`Shard*`)

| Class               | Base         | Role                                                                                                                                        |
| ------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ShardProtocol`     | `RefCounted` | Coupled `Pre-1.0` client wire framing (`0.1.0-pre.1`), role checks, float-safe integer parsing, and `.repro.jsonl` NDJSON parser            |
| `ShardContext`      | `RefCounted` | Frozen `EnvClosure` reader (`get_flag()`, `has_claim()`, `get_participant()`, deterministic virtual clock `now()`, `apply_env_patch()`)     |
| `ShardClient`       | `Node`       | Client ↔ room envelope encoder/dispatcher (`client.hello`, `client.action`, `room.welcome`, `room.iframe`, `room.pframe`, `room.env_patch`) |
| `ShardSynchronizer` | `Node`       | Keyframe (`iframe`) / delta (`pframe`) entity property binder, delta capture, and state projector                                           |
| `ShardCheckpoint`   | `Node`       | Explicit game state `save_checkpoint` / `load_checkpoint` / schema migration hook for reconnect snapshots and local test fixtures           |
| `ShardSignal`       | `RefCounted` | Strict read-only telemetry & domain-event observer (deep-copies payloads; never mutates game state or touches global RNG)                   |
| `ShardReplayPlayer` | `Node`       | Nearest-keyframe seeker and delta folder for replay scrubbing                                                                               |
| `ShardTestHarness`  | `RefCounted` | Headless `.repro.jsonl` NDJSON fixture runner with state and telemetry assertions for `GdUnit4` / `GUT`                                     |

## Headless `Godot 4.8-stable` Verification & Web Export

```bash
# Run headless GDScript unit & .repro.jsonl fixture suite
godot --headless --path packages/godot-addon --script res://tests/verify_addon.gd

# Export minimal smoke scene to Web headlessly
mkdir -p packages/godot-addon/build/web
godot --headless --path packages/godot-addon --export-release "Web" build/web/index.html
```

## License

Dual-licensed under either of:

- **MIT License** ([`addons/sceneshard/LICENSE-MIT`](./addons/sceneshard/LICENSE-MIT))
- **Apache License, Version 2.0** ([`addons/sceneshard/LICENSE-APACHE`](./addons/sceneshard/LICENSE-APACHE))

at your option.
