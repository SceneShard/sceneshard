import { type EnvClosure, validateEnvClosure } from "./env-closure.js";
import {
  isJsonObject,
  isNonNegativeSafeInteger,
  isPlainObject,
  type JsonObject,
  type ProtocolValidationIssue,
  type ProtocolValidationResult,
} from "./json.js";
import {
  isCompatibleWireVersion,
  isShardRole,
  PROTOCOL_WIRE_VERSION,
  type ShardRole,
} from "./version.js";

export interface ReplayCommandEntry {
  seat: number;
  action: string;
  data: JsonObject;
}

export interface ReplayDomainEvent {
  event: string;
  data: JsonObject;
}

export interface WireClientHelloPayload {
  buildSha: string;
  seat?: number;
  reconnectSeq?: number;
  accessToken?: string;
}

export interface WireClientActionPayload {
  action: string;
  tick?: number;
  data: JsonObject;
}

export interface WireClientPingPayload {
  clientTimeMs: number;
}

export interface WireRoomWelcomePayload {
  roomId: string;
  seat: number;
  role: ShardRole;
  buildSha: string;
  envClosure: EnvClosure;
  latestSeq: number;
}

/**
 * Keyframe snapshot of replicated world entities/properties delivered to a client.
 */
export interface WireRoomIframePayload {
  tick: number;
  turn?: number;
  visibilityMask?: number;
  replicatedWorld: JsonObject;
}

export interface WireRoomPframePayload {
  tick: number;
  baseTick: number;
  turn?: number;
  delta?: JsonObject;
  commands?: ReplayCommandEntry[];
  events?: ReplayDomainEvent[];
}

export interface WireRoomEnvPatchPayload {
  tick: number;
  patch: JsonObject;
}

export interface WireRoomPongPayload {
  clientTimeMs: number;
  serverTimeMs: number;
}

export interface WireRoomErrorPayload {
  code: string;
  message: string;
  retryable?: boolean;
}

export interface WireEnvelopeBase<TType extends string, TPayload> {
  v: string;
  type: TType;
  seq: number;
  roomId?: string;
  tsMs?: number;
  payload: TPayload;
}

export type WireClientHelloEnvelope = WireEnvelopeBase<"client.hello", WireClientHelloPayload>;
export type WireClientActionEnvelope = WireEnvelopeBase<"client.action", WireClientActionPayload>;
export type WireClientPingEnvelope = WireEnvelopeBase<"client.ping", WireClientPingPayload>;
export type WireRoomWelcomeEnvelope = WireEnvelopeBase<"room.welcome", WireRoomWelcomePayload>;
export type WireRoomIframeEnvelope = WireEnvelopeBase<"room.iframe", WireRoomIframePayload>;
export type WireRoomPframeEnvelope = WireEnvelopeBase<"room.pframe", WireRoomPframePayload>;
export type WireRoomEnvPatchEnvelope = WireEnvelopeBase<"room.env_patch", WireRoomEnvPatchPayload>;
export type WireRoomPongEnvelope = WireEnvelopeBase<"room.pong", WireRoomPongPayload>;
export type WireRoomErrorEnvelope = WireEnvelopeBase<"room.error", WireRoomErrorPayload>;

export type WireClientEnvelope =
  | WireClientHelloEnvelope
  | WireClientActionEnvelope
  | WireClientPingEnvelope;

export type WireRoomEnvelope =
  | WireRoomWelcomeEnvelope
  | WireRoomIframeEnvelope
  | WireRoomPframeEnvelope
  | WireRoomEnvPatchEnvelope
  | WireRoomPongEnvelope
  | WireRoomErrorEnvelope;

export type WireEnvelope = WireClientEnvelope | WireRoomEnvelope;
export type WireMessageType = WireEnvelope["type"];

const ALLOWED_ENVELOPE_KEYS = new Set(["v", "type", "seq", "roomId", "tsMs", "payload"]);
const ALLOWED_IFRAME_KEYS = new Set(["tick", "turn", "visibilityMask", "replicatedWorld"]);

export function validateCommandEntries(
  input: unknown,
  basePath: string,
  issues: ProtocolValidationIssue[],
): void {
  if (!Array.isArray(input)) {
    issues.push({
      severity: "error",
      path: basePath,
      message: `\`${basePath}\` must be an array of command entries.`,
    });
    return;
  }
  for (let i = 0; i < input.length; i += 1) {
    const entry = input[i];
    const entryPath = `${basePath}[${i}]`;
    if (!isPlainObject(entry)) {
      issues.push({
        severity: "error",
        path: entryPath,
        message: `\`${entryPath}\` must be an object.`,
      });
      continue;
    }
    if (!isNonNegativeSafeInteger(entry.seat)) {
      issues.push({
        severity: "error",
        path: `${entryPath}.seat`,
        message: `\`${entryPath}.seat\` must be a non-negative integer.`,
      });
    }
    if (typeof entry.action !== "string" || entry.action.trim().length === 0) {
      issues.push({
        severity: "error",
        path: `${entryPath}.action`,
        message: `\`${entryPath}.action\` must be a non-empty string.`,
      });
    }
    if (!isJsonObject(entry.data)) {
      issues.push({
        severity: "error",
        path: `${entryPath}.data`,
        message: `\`${entryPath}.data\` must be a JSON object.`,
      });
    }
  }
}

export function validateDomainEvents(
  input: unknown,
  basePath: string,
  issues: ProtocolValidationIssue[],
): void {
  if (!Array.isArray(input)) {
    issues.push({
      severity: "error",
      path: basePath,
      message: `\`${basePath}\` must be an array of domain events.`,
    });
    return;
  }
  for (let i = 0; i < input.length; i += 1) {
    const entry = input[i];
    const entryPath = `${basePath}[${i}]`;
    if (!isPlainObject(entry)) {
      issues.push({
        severity: "error",
        path: entryPath,
        message: `\`${entryPath}\` must be an object.`,
      });
      continue;
    }
    if (typeof entry.event !== "string" || entry.event.trim().length === 0) {
      issues.push({
        severity: "error",
        path: `${entryPath}.event`,
        message: `\`${entryPath}.event\` must be a non-empty string.`,
      });
    }
    if (!isJsonObject(entry.data)) {
      issues.push({
        severity: "error",
        path: `${entryPath}.data`,
        message: `\`${entryPath}.data\` must be a JSON object.`,
      });
    }
  }
}

export function validateIframeFields(
  payload: Record<string, unknown>,
  basePath: string,
  issues: ProtocolValidationIssue[],
  extraAllowedKeys?: ReadonlySet<string>,
): void {
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_IFRAME_KEYS.has(key) && !extraAllowedKeys?.has(key)) {
      issues.push({
        severity: "error",
        path: `${basePath}.${key}`,
        message: `Unknown iframe property "${key}".`,
      });
    }
  }
  if (!isNonNegativeSafeInteger(payload.tick)) {
    issues.push({
      severity: "error",
      path: `${basePath}.tick`,
      message: `\`${basePath}.tick\` must be a non-negative integer.`,
    });
  }
  if (payload.turn !== undefined && !isNonNegativeSafeInteger(payload.turn)) {
    issues.push({
      severity: "error",
      path: `${basePath}.turn`,
      message: `\`${basePath}.turn\` must be a non-negative integer when provided.`,
    });
  }
  if (payload.visibilityMask !== undefined && !isNonNegativeSafeInteger(payload.visibilityMask)) {
    issues.push({
      severity: "error",
      path: `${basePath}.visibilityMask`,
      message: `\`${basePath}.visibilityMask\` must be a non-negative integer bitmask when provided.`,
    });
  }
  if (!isJsonObject(payload.replicatedWorld)) {
    issues.push({
      severity: "error",
      path: `${basePath}.replicatedWorld`,
      message: `\`${basePath}.replicatedWorld\` must be a JSON object.`,
    });
  }
}

export function validatePframeFields(
  payload: Record<string, unknown>,
  basePath: string,
  issues: ProtocolValidationIssue[],
): void {
  if (!isNonNegativeSafeInteger(payload.tick)) {
    issues.push({
      severity: "error",
      path: `${basePath}.tick`,
      message: `\`${basePath}.tick\` must be a non-negative integer.`,
    });
  }
  if (!isNonNegativeSafeInteger(payload.baseTick)) {
    issues.push({
      severity: "error",
      path: `${basePath}.baseTick`,
      message: `\`${basePath}.baseTick\` must be a non-negative integer.`,
    });
  } else if (isNonNegativeSafeInteger(payload.tick) && payload.baseTick > payload.tick) {
    issues.push({
      severity: "error",
      path: `${basePath}.baseTick`,
      message: `\`${basePath}.baseTick\` (${payload.baseTick}) cannot exceed \`tick\` (${payload.tick}).`,
    });
  }
  if (payload.turn !== undefined && !isNonNegativeSafeInteger(payload.turn)) {
    issues.push({
      severity: "error",
      path: `${basePath}.turn`,
      message: `\`${basePath}.turn\` must be a non-negative integer when provided.`,
    });
  }
  if (payload.delta !== undefined && !isJsonObject(payload.delta)) {
    issues.push({
      severity: "error",
      path: `${basePath}.delta`,
      message: `\`${basePath}.delta\` must be a JSON object when provided.`,
    });
  }
  if (payload.commands !== undefined) {
    validateCommandEntries(payload.commands, `${basePath}.commands`, issues);
  }
  if (payload.events !== undefined) {
    validateDomainEvents(payload.events, `${basePath}.events`, issues);
  }
}

/**
 * Validates a client ↔ room wire framing envelope against `PROTOCOL_WIRE_VERSION`.
 */
export function validateWireEnvelope(input: unknown): ProtocolValidationResult<WireEnvelope> {
  const issues: ProtocolValidationIssue[] = [];

  if (!isPlainObject(input)) {
    return {
      valid: false,
      issues: [
        {
          severity: "error",
          path: "$",
          message: "Wire envelope must be a plain JSON object.",
        },
      ],
    };
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
      issues.push({
        severity: "error",
        path: key,
        message: `Unknown wire envelope property "${key}".`,
      });
    }
  }

  if (!isCompatibleWireVersion(input.v)) {
    issues.push({
      severity: "error",
      path: "v",
      message: `Unsupported wire version ${JSON.stringify(input.v)} (expected "${PROTOCOL_WIRE_VERSION}").`,
    });
  }

  if (!isNonNegativeSafeInteger(input.seq)) {
    issues.push({
      severity: "error",
      path: "seq",
      message: "`seq` must be a non-negative integer.",
    });
  }

  if (
    input.roomId !== undefined &&
    (typeof input.roomId !== "string" || input.roomId.trim().length === 0)
  ) {
    issues.push({
      severity: "error",
      path: "roomId",
      message: "`roomId` must be a non-empty string when provided.",
    });
  }

  if (input.tsMs !== undefined && !isNonNegativeSafeInteger(input.tsMs)) {
    issues.push({
      severity: "error",
      path: "tsMs",
      message: "`tsMs` must be a non-negative integer timestamp when provided.",
    });
  }

  const payload = input.payload;
  if (!isPlainObject(payload)) {
    issues.push({
      severity: "error",
      path: "payload",
      message: "`payload` must be a plain object.",
    });
    return { valid: false, issues };
  }

  switch (input.type) {
    case "client.hello": {
      if (typeof payload.buildSha !== "string" || payload.buildSha.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "payload.buildSha",
          message: "`payload.buildSha` must be a non-empty string.",
        });
      }
      if (payload.seat !== undefined && !isNonNegativeSafeInteger(payload.seat)) {
        issues.push({
          severity: "error",
          path: "payload.seat",
          message: "`payload.seat` must be a non-negative integer when provided.",
        });
      }
      if (payload.reconnectSeq !== undefined && !isNonNegativeSafeInteger(payload.reconnectSeq)) {
        issues.push({
          severity: "error",
          path: "payload.reconnectSeq",
          message: "`payload.reconnectSeq` must be a non-negative integer when provided.",
        });
      }
      if (
        payload.accessToken !== undefined &&
        (typeof payload.accessToken !== "string" || payload.accessToken.trim().length === 0)
      ) {
        issues.push({
          severity: "error",
          path: "payload.accessToken",
          message: "`payload.accessToken` must be a non-empty string when provided.",
        });
      }
      break;
    }

    case "client.action": {
      if (typeof payload.action !== "string" || payload.action.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "payload.action",
          message: "`payload.action` must be a non-empty string.",
        });
      }
      if (payload.tick !== undefined && !isNonNegativeSafeInteger(payload.tick)) {
        issues.push({
          severity: "error",
          path: "payload.tick",
          message: "`payload.tick` must be a non-negative integer when provided.",
        });
      }
      if (!isJsonObject(payload.data)) {
        issues.push({
          severity: "error",
          path: "payload.data",
          message: "`payload.data` must be a JSON-serializable plain object.",
        });
      }
      break;
    }

    case "client.ping": {
      if (!isNonNegativeSafeInteger(payload.clientTimeMs)) {
        issues.push({
          severity: "error",
          path: "payload.clientTimeMs",
          message: "`payload.clientTimeMs` must be a non-negative integer.",
        });
      }
      break;
    }

    case "room.welcome": {
      if (typeof payload.roomId !== "string" || payload.roomId.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "payload.roomId",
          message: "`payload.roomId` must be a non-empty string.",
        });
      }
      if (!isNonNegativeSafeInteger(payload.seat)) {
        issues.push({
          severity: "error",
          path: "payload.seat",
          message: "`payload.seat` must be a non-negative integer.",
        });
      }
      if (!isShardRole(payload.role)) {
        issues.push({
          severity: "error",
          path: "payload.role",
          message: '`payload.role` must be one of "developer", "qa", "playtester", or "player".',
        });
      }
      if (typeof payload.buildSha !== "string" || payload.buildSha.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "payload.buildSha",
          message: "`payload.buildSha` must be a non-empty string.",
        });
      }
      if ("sandbox" in payload) {
        issues.push({
          severity: "error",
          path: "payload.sandbox",
          message: 'Unknown welcome property "sandbox".',
        });
      }
      if (!isNonNegativeSafeInteger(payload.latestSeq)) {
        issues.push({
          severity: "error",
          path: "payload.latestSeq",
          message: "`payload.latestSeq` must be a non-negative integer.",
        });
      }
      const closureValidation = validateEnvClosure(payload.envClosure, "payload.envClosure");
      issues.push(...closureValidation.issues);
      break;
    }

    case "room.iframe": {
      validateIframeFields(payload, "payload", issues);
      break;
    }

    case "room.pframe": {
      validatePframeFields(payload, "payload", issues);
      break;
    }

    case "room.env_patch": {
      if (!isNonNegativeSafeInteger(payload.tick)) {
        issues.push({
          severity: "error",
          path: "payload.tick",
          message: "`payload.tick` must be a non-negative integer.",
        });
      }
      if (!isJsonObject(payload.patch)) {
        issues.push({
          severity: "error",
          path: "payload.patch",
          message: "`payload.patch` must be a JSON object.",
        });
      }
      break;
    }

    case "room.pong": {
      if (!isNonNegativeSafeInteger(payload.clientTimeMs)) {
        issues.push({
          severity: "error",
          path: "payload.clientTimeMs",
          message: "`payload.clientTimeMs` must be a non-negative integer.",
        });
      }
      if (!isNonNegativeSafeInteger(payload.serverTimeMs)) {
        issues.push({
          severity: "error",
          path: "payload.serverTimeMs",
          message: "`payload.serverTimeMs` must be a non-negative integer.",
        });
      }
      break;
    }

    case "room.error": {
      if (typeof payload.code !== "string" || payload.code.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "payload.code",
          message: "`payload.code` must be a non-empty error code string.",
        });
      }
      if (typeof payload.message !== "string" || payload.message.trim().length === 0) {
        issues.push({
          severity: "error",
          path: "payload.message",
          message: "`payload.message` must be a non-empty error message.",
        });
      }
      if (payload.retryable !== undefined && typeof payload.retryable !== "boolean") {
        issues.push({
          severity: "error",
          path: "payload.retryable",
          message: "`payload.retryable` must be a boolean when provided.",
        });
      }
      break;
    }

    default: {
      issues.push({
        severity: "error",
        path: "type",
        message: `Unsupported wire message type ${JSON.stringify(input.type)}.`,
      });
    }
  }

  if (issues.some((issue) => issue.severity === "error")) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    issues,
    value: input as unknown as WireEnvelope,
  };
}

/**
 * Validates and serializes a `WireEnvelope` into a single-line JSON wire frame.
 */
export function encodeWireEnvelope(envelope: WireEnvelope): string {
  const validation = validateWireEnvelope(envelope);
  if (!validation.valid) {
    const details = validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    throw new Error(`Invalid WireEnvelope: ${details}`);
  }
  return JSON.stringify(envelope);
}

/**
 * Parses and validates a JSON wire frame string into a typed `WireEnvelope`.
 */
export function decodeWireEnvelope(rawJson: string): ProtocolValidationResult<WireEnvelope> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    return {
      valid: false,
      issues: [
        {
          severity: "error",
          path: "$",
          message: `Invalid wire JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return validateWireEnvelope(parsed);
}
