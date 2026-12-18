import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveReleaseTarget } from "../../../scripts/resolve-release-target.mjs";
import {
  canonicalizeJson,
  decodeWireEnvelope,
  type EnvClosure,
  encodeWireEnvelope,
  findNearestIframe,
  hasMinimumRole,
  isCompatibleWireVersion,
  PROTOCOL_PACKAGE_VERSION,
  PROTOCOL_WIRE_VERSION,
  parseReplayTapeNdjson,
  type ReplayTapeRecord,
  serializeCanonicalEnvClosure,
  serializeReplayTapeNdjson,
  validateEnvClosure,
  validateWireEnvelope,
  type WireEnvelope,
} from "../src/index.js";

const protocolDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(protocolDir, "..", "..");

function makeSampleClosure(): EnvClosure {
  return {
    schemaVersion: 1,
    buildSha: "9f2a1c4e8b",
    rulesVersion: "1.4.2",
    seed: "0x8a3f0042",
    epochMs: 1797552000000,
    flags: {
      "rules.sudden_death_turn": { value: 40, variant: "treatment-b" },
      "ai.rival_aggression": { value: 0.72, variant: "exp-14" },
      "ui.high_contrast_board": { value: true },
    },
    claims: ["founder_pack", "season_1_pass"],
    matchConfig: {
      mode: "ranked",
      timeControl: "3d",
    },
    participants: [
      {
        seat: 0,
        claims: ["founder_pack"],
        loadoutHash: "e21b99",
        simProps: { rankTier: "gold" },
      },
      {
        seat: 1,
        simProps: { rankTier: "silver" },
      },
    ],
  };
}

describe("@sceneshard/protocol packaging & OIDC provenance metadata", () => {
  const pkg = JSON.parse(readFileSync(resolve(protocolDir, "package.json"), "utf8")) as {
    name: string;
    version: string;
    license: string;
    dependencies?: Record<string, string>;
    files: string[];
  };

  it("matches PROTOCOL_PACKAGE_VERSION, dual-license files, and OIDC release target resolver", () => {
    expect(pkg.name).toBe("@sceneshard/protocol");
    expect(pkg.version).toBe(PROTOCOL_PACKAGE_VERSION);
    expect(pkg.license).toBe("MIT OR Apache-2.0");
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.files).toEqual(
      expect.arrayContaining([
        "dist",
        "README.md",
        "CHANGELOG.md",
        "LICENSE-MIT",
        "LICENSE-APACHE",
      ]),
    );

    const rootMit = readFileSync(resolve(repoRoot, "LICENSE-MIT"), "utf8");
    const rootApache = readFileSync(resolve(repoRoot, "LICENSE-APACHE"), "utf8");
    expect(readFileSync(resolve(protocolDir, "LICENSE-MIT"), "utf8")).toBe(rootMit);
    expect(readFileSync(resolve(protocolDir, "LICENSE-APACHE"), "utf8")).toBe(rootApache);

    expect(
      resolveReleaseTarget({
        repoRoot,
        eventName: "release",
        releaseTag: `protocol-v${pkg.version}`,
      }),
    ).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      packageName: "@sceneshard/protocol",
      packageVersion: pkg.version,
    });

    expect(
      resolveReleaseTarget({
        repoRoot,
        eventName: "workflow_dispatch",
        packageInput: "@sceneshard/protocol",
      }),
    ).toEqual({
      slug: "protocol",
      packageDir: "packages/protocol",
      packageName: "@sceneshard/protocol",
      packageVersion: pkg.version,
    });
  });
});

describe("roles & wire version guards", () => {
  it("enforces 4-tier capability ordering and Pre-1.0 coupled wire version checks", () => {
    expect(hasMinimumRole("developer", "developer")).toBe(true);
    expect(hasMinimumRole("developer", "qa")).toBe(true);
    expect(hasMinimumRole("qa", "playtester")).toBe(true);
    expect(hasMinimumRole("qa", "developer")).toBe(false);
    expect(hasMinimumRole("playtester", "player")).toBe(true);
    expect(hasMinimumRole("player", "playtester")).toBe(false);

    expect(isCompatibleWireVersion(PROTOCOL_WIRE_VERSION)).toBe(true);
    expect(isCompatibleWireVersion("0.0.0")).toBe(false);
    expect(isCompatibleWireVersion(1)).toBe(false);
  });
});

describe("EnvClosure validation & canonicalization", () => {
  it("validates a well-formed EnvClosure and canonicalizes deterministically regardless of key order", () => {
    const closureA = makeSampleClosure();
    const validation = validateEnvClosure(closureA);
    expect(validation.valid).toBe(true);
    expect(validation.issues).toEqual([]);

    const closureB: EnvClosure = {
      participants: closureA.participants,
      matchConfig: { timeControl: "3d", mode: "ranked" },
      claims: closureA.claims,
      flags: {
        "ui.high_contrast_board": { value: true },
        "ai.rival_aggression": { variant: "exp-14", value: 0.72 },
        "rules.sudden_death_turn": { value: 40, variant: "treatment-b" },
      },
      epochMs: closureA.epochMs,
      seed: closureA.seed,
      rulesVersion: closureA.rulesVersion,
      buildSha: closureA.buildSha,
      schemaVersion: 1,
    };

    expect(serializeCanonicalEnvClosure(closureA)).toBe(serializeCanonicalEnvClosure(closureB));
    expect(canonicalizeJson({ b: -0, a: [1, { z: true, m: null }] })).toBe(
      '{"a":[1,{"m":null,"z":true}],"b":0}',
    );
  });

  it("rejects sensitive/PII keys, unknown participant fields, and duplicate seats", () => {
    const leaky = makeSampleClosure() as unknown as Record<string, unknown>;
    leaky.matchConfig = { mode: "ranked", player_email: "alice@example.com" };
    leaky.participants = [
      {
        seat: 0,
        unknownField: "unexpected",
        simProps: { access_token: "secret123" },
      },
      {
        seat: 0,
      },
    ];

    const result = validateEnvClosure(leaky);
    expect(result.valid).toBe(false);
    const paths = result.issues.map((i) => i.path);
    expect(paths).toContain("envClosure.matchConfig.player_email");
    expect(paths).toContain("envClosure.participants[0].unknownField");
    expect(paths).toContain("envClosure.participants[0].simProps.access_token");
    expect(paths).toContain("envClosure.participants[1].seat");
  });
});

describe("wire framing envelopes & JSON codecs", () => {
  it("encodes and decodes all client and room wire envelope variants cleanly", () => {
    const closure = makeSampleClosure();
    const envelopes: WireEnvelope[] = [
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "client.hello",
        seq: 0,
        payload: { buildSha: closure.buildSha, seat: 0, reconnectSeq: 12 },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "client.action",
        seq: 1,
        roomId: "room_ttc_01",
        payload: { action: "place_mark", tick: 3, data: { cell: 4 } },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "client.ping",
        seq: 2,
        payload: { clientTimeMs: 1000 },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "room.welcome",
        seq: 1,
        roomId: "room_ttc_01",
        payload: {
          roomId: "room_ttc_01",
          seat: 0,
          role: "developer",
          buildSha: closure.buildSha,
          envClosure: closure,
          latestSeq: 1,
        },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "room.iframe",
        seq: 2,
        payload: {
          tick: 0,
          turn: 0,
          visibilityMask: 0b11,
          replicatedWorld: { board: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
        },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "room.pframe",
        seq: 3,
        payload: {
          tick: 1,
          baseTick: 0,
          turn: 1,
          delta: { "board[4]": 1 },
          commands: [{ seat: 0, action: "place_mark", data: { cell: 4 } }],
          events: [{ event: "MarkPlaced", data: { seat: 0, cell: 4 } }],
        },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "room.env_patch",
        seq: 4,
        payload: {
          tick: 2,
          patch: { "rules.sudden_death_turn": 25 },
        },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "room.pong",
        seq: 5,
        payload: { clientTimeMs: 1000, serverTimeMs: 1012 },
      },
      {
        v: PROTOCOL_WIRE_VERSION,
        type: "room.error",
        seq: 6,
        payload: { code: "INVALID_TURN", message: "Not your turn.", retryable: false },
      },
    ];

    for (const envelope of envelopes) {
      const encoded = encodeWireEnvelope(envelope);
      expect(encoded.includes("\n")).toBe(false);
      const decoded = decodeWireEnvelope(encoded);
      expect(decoded.valid).toBe(true);
      expect(decoded.value).toEqual(envelope);
    }
  });

  it("rejects mismatched wire versions, malformed JSON, unknown iframe fields, and invalid pframe baseTick", () => {
    expect(decodeWireEnvelope("{bad json").valid).toBe(false);

    const badVersion = validateWireEnvelope({
      v: "9.9.9",
      type: "client.ping",
      seq: 1,
      payload: { clientTimeMs: 10 },
    });
    expect(badVersion.valid).toBe(false);
    expect(badVersion.issues[0]?.path).toBe("v");

    const unknownIframeProp = validateWireEnvelope({
      v: PROTOCOL_WIRE_VERSION,
      type: "room.iframe",
      seq: 1,
      payload: { tick: 0, replicatedWorld: {}, extraField: {} },
    });
    expect(unknownIframeProp.valid).toBe(false);
    expect(unknownIframeProp.issues.some((i) => i.path === "payload.extraField")).toBe(true);

    const badPframe = validateWireEnvelope({
      v: PROTOCOL_WIRE_VERSION,
      type: "room.pframe",
      seq: 2,
      payload: { tick: 2, baseTick: 5 },
    });
    expect(badPframe.valid).toBe(false);
    expect(badPframe.issues.some((i) => i.path === "payload.baseTick")).toBe(true);
  });
});

describe(".repro.jsonl replay & input-tape NDJSON codec", () => {
  it("serializes, parses, and seeks nearest keyframes across a multi-record .repro.jsonl tape", () => {
    const closure = makeSampleClosure();
    const records: ReplayTapeRecord[] = [
      {
        recordType: "header",
        schemaVersion: 1,
        replayId: "rep_ttc_bug_42",
        wireVersion: PROTOCOL_WIRE_VERSION,
        envClosure: closure,
      },
      {
        recordType: "iframe",
        seq: 1,
        tick: 0,
        turn: 0,
        replicatedWorld: { board: [0, 0, 0, 0, 0, 0, 0, 0, 0], activeSeat: 0 },
      },
      {
        recordType: "input",
        seq: 2,
        tick: 1,
        seat: 0,
        action: "place_mark",
        data: { cell: 4 },
      },
      {
        recordType: "pframe",
        seq: 3,
        tick: 1,
        baseTick: 0,
        turn: 1,
        delta: { board: [0, 0, 0, 0, 1, 0, 0, 0, 0], activeSeat: 1 },
        commands: [{ seat: 0, action: "place_mark", data: { cell: 4 } }],
        events: [{ event: "MarkPlaced", data: { seat: 0, cell: 4 } }],
      },
      {
        recordType: "env_patch",
        seq: 4,
        tick: 2,
        patch: { "rules.sudden_death_turn": 30 },
      },
      {
        recordType: "iframe",
        seq: 5,
        tick: 2,
        turn: 2,
        replicatedWorld: { board: [2, 0, 0, 0, 1, 0, 0, 0, 0], activeSeat: 0 },
      },
      {
        recordType: "assert",
        seq: 6,
        tick: 2,
        target: "state",
        path: "activeSeat",
        equals: 0,
      },
    ];

    const ndjson = `# SceneShard repro fixture\n${serializeReplayTapeNdjson(records)}`;
    const parsed = parseReplayTapeNdjson(ndjson);

    expect(parsed.valid).toBe(true);
    expect(parsed.issues).toEqual([]);
    expect(parsed.header?.replayId).toBe("rep_ttc_bug_42");
    expect(parsed.records).toEqual(records);

    expect(findNearestIframe(parsed.records, 0)?.tick).toBe(0);
    expect(findNearestIframe(parsed.records, 1)?.tick).toBe(0);
    expect(findNearestIframe(parsed.records, 2)?.tick).toBe(2);
    expect(findNearestIframe(parsed.records, 99)?.tick).toBe(2);
    expect(findNearestIframe(parsed.records, -1)).toBeUndefined();
  });

  it("reports line-accurate errors on missing header, unknown header fields, or non-monotonic seq", () => {
    const missingHeader = parseReplayTapeNdjson(
      JSON.stringify({
        recordType: "iframe",
        seq: 1,
        tick: 0,
        replicatedWorld: {},
      }),
    );
    expect(missingHeader.valid).toBe(false);
    expect(missingHeader.issues[0]?.line).toBe(1);

    const closure = makeSampleClosure();
    const badSeq = parseReplayTapeNdjson(
      [
        JSON.stringify({
          recordType: "header",
          schemaVersion: 1,
          replayId: "rep_bad_seq",
          wireVersion: PROTOCOL_WIRE_VERSION,
          envClosure: closure,
          unexpectedKey: true,
        }),
        JSON.stringify({
          recordType: "iframe",
          seq: 5,
          tick: 0,
          replicatedWorld: {},
        }),
        JSON.stringify({
          recordType: "iframe",
          seq: 5,
          tick: 1,
          replicatedWorld: {},
        }),
      ].join("\n"),
    );
    expect(badSeq.valid).toBe(false);
    expect(badSeq.issues.some((i) => i.line === 1 && i.path.endsWith("unexpectedKey"))).toBe(true);
    expect(badSeq.issues.some((i) => i.line === 3 && i.path.endsWith(".seq"))).toBe(true);
  });
});
