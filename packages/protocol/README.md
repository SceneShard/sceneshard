# `@sceneshard/protocol`

[![npm version](https://img.shields.io/npm/v/@sceneshard/protocol.svg)](https://www.npmjs.com/package/@sceneshard/protocol)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

Open `Pre-1.0` client wire framing, `EnvClosure` session schemas, and `.repro.jsonl` replay / input-tape codecs shared between the SceneShard CLI, local development loopback tooling, and the Godot 4 client addon (`addons/sceneshard/`).

> **Wire Stability (`Pre-1.0`):** Wire framing (`PROTOCOL_WIRE_VERSION = "0.1.0-pre.1"`) is version-coupled to `addons/sceneshard/` while the protocol matures toward `1.0`.

## Highlights

- **Zero runtime dependencies** — pure ESM TypeScript with runtime validators that run identically in Node.js (`>= 22.15.0`), edge runtimes, and browsers.
- **Frozen `EnvClosure` schemas** — validates session-start feature flags, virtual clock epochs, non-PII seat claims/properties, sensitive-key rejection, and deterministic JSON canonicalization.
- **Client ↔ Room wire envelopes** — typed envelopes and JSON codecs for session handshake (`client.hello`, `room.welcome`), player actions (`client.action`), replicated world snapshots and deltas (`room.iframe`, `room.pframe`), live environment patches (`room.env_patch`), keepalive (`client.ping`, `room.pong`), and errors (`room.error`).
- **`.repro.jsonl` NDJSON replay & test tapes** — line-oriented parser, serializer, and nearest-keyframe seek helper for client replay scrubbing and headless Godot `ShardTestHarness` fixtures.

## Quick Example

```ts
import {
  PROTOCOL_WIRE_VERSION,
  encodeWireEnvelope,
  findNearestIframe,
  parseReplayTapeNdjson,
  validateEnvClosure,
} from "@sceneshard/protocol";

const closureResult = validateEnvClosure({
  schemaVersion: 1,
  buildSha: "9f2a1c4",
  rulesVersion: "1.0.0",
  seed: "0x8a3f",
  epochMs: 1797552000000,
  flags: {
    "rules.sudden_death_turn": { value: 40, variant: "treatment-b" },
  },
  claims: ["founder_pack"],
  participants: [{ seat: 0, simProps: { rankTier: "gold" } }],
});

if (!closureResult.valid || !closureResult.value) {
  throw new Error(closureResult.issues.map((i) => i.message).join("; "));
}

const frameJson = encodeWireEnvelope({
  v: PROTOCOL_WIRE_VERSION,
  type: "client.action",
  seq: 1,
  payload: {
    action: "place_mark",
    tick: 1,
    data: { cell: 4 },
  },
});

const tape = parseReplayTapeNdjson(
  [
    JSON.stringify({
      recordType: "header",
      schemaVersion: 1,
      replayId: "rep_01",
      wireVersion: PROTOCOL_WIRE_VERSION,
      envClosure: closureResult.value,
    }),
    JSON.stringify({
      recordType: "iframe",
      seq: 1,
      tick: 0,
      replicatedWorld: { board: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    }),
  ].join("\n"),
);

const keyframe = tape.valid ? findNearestIframe(tape.records, 5) : undefined;
```

## License

Dual-licensed under either of:

- **MIT License** ([`LICENSE-MIT`](./LICENSE-MIT))
- **Apache License, Version 2.0** ([`LICENSE-APACHE`](./LICENSE-APACHE))

at your option.
