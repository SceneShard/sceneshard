import { type EnvClosure, validateEnvClosure } from "./env-closure.js";
import {
  isJsonObject,
  isJsonValue,
  isNonNegativeSafeInteger,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  type ProtocolValidationIssue,
  type ProtocolValidationResult,
} from "./json.js";
import { isCompatibleWireVersion, PROTOCOL_WIRE_VERSION } from "./version.js";
import {
  type ReplayCommandEntry,
  type ReplayDomainEvent,
  validateIframeFields,
  validatePframeFields,
} from "./wire.js";

export interface ReplayHeaderRecord {
  recordType: "header";
  schemaVersion: 1;
  replayId: string;
  wireVersion: string;
  envClosure: EnvClosure;
}

export interface ReplayIframeRecord {
  recordType: "iframe";
  seq: number;
  tick: number;
  turn?: number;
  visibilityMask?: number;
  replicatedWorld: JsonObject;
}

export interface ReplayPframeRecord {
  recordType: "pframe";
  seq: number;
  tick: number;
  baseTick: number;
  turn?: number;
  delta?: JsonObject;
  commands?: ReplayCommandEntry[];
  events?: ReplayDomainEvent[];
}

export interface ReplayInputRecord {
  recordType: "input";
  seq: number;
  tick: number;
  seat: number;
  action: string;
  data: JsonObject;
}

export interface ReplayEnvPatchRecord {
  recordType: "env_patch";
  seq: number;
  tick: number;
  patch: JsonObject;
}

export const REPLAY_ASSERT_TARGETS = ["state", "telemetry"] as const;
export type ReplayAssertTarget = (typeof REPLAY_ASSERT_TARGETS)[number];

/**
 * Declarative `.repro.jsonl` regression assertion evaluated locally by `ShardTestHarness` (`GdUnit4` / `GUT`).
 */
export interface ReplayAssertRecord {
  recordType: "assert";
  seq: number;
  tick: number;
  target: ReplayAssertTarget;
  path: string;
  equals: JsonValue;
}

export type ReplayBodyRecord =
  | ReplayIframeRecord
  | ReplayPframeRecord
  | ReplayInputRecord
  | ReplayEnvPatchRecord
  | ReplayAssertRecord;

export type ReplayTapeRecord = ReplayHeaderRecord | ReplayBodyRecord;

export interface ReplayTapeParseResult {
  valid: boolean;
  issues: ProtocolValidationIssue[];
  header?: ReplayHeaderRecord;
  records: ReplayTapeRecord[];
}

const ALLOWED_HEADER_KEYS = new Set([
  "recordType",
  "schemaVersion",
  "replayId",
  "wireVersion",
  "envClosure",
]);
const REPLAY_IFRAME_EXTRA_KEYS = new Set(["recordType", "seq"]);

function isReplayAssertTarget(value: unknown): value is ReplayAssertTarget {
  return typeof value === "string" && (REPLAY_ASSERT_TARGETS as readonly string[]).includes(value);
}

/**
 * Validates a single replay / `.repro.jsonl` tape record.
 */
export function validateReplayRecord(
  input: unknown,
  basePath = "$",
): ProtocolValidationResult<ReplayTapeRecord> {
  const issues: ProtocolValidationIssue[] = [];

  if (!isPlainObject(input)) {
    return {
      valid: false,
      issues: [
        {
          severity: "error",
          path: basePath,
          message: "Replay tape record must be a plain JSON object.",
        },
      ],
    };
  }

  switch (input.recordType) {
    case "header": {
      for (const key of Object.keys(input)) {
        if (!ALLOWED_HEADER_KEYS.has(key)) {
          issues.push({
            severity: "error",
            path: `${basePath}.${key}`,
            message: `Unknown replay header property "${key}".`,
          });
        }
      }
      if (input.schemaVersion !== 1) {
        issues.push({
          severity: "error",
          path: `${basePath}.schemaVersion`,
          message: `\`${basePath}.schemaVersion\` must be \`1\`.`,
        });
      }
      if (typeof input.replayId !== "string" || input.replayId.trim().length === 0) {
        issues.push({
          severity: "error",
          path: `${basePath}.replayId`,
          message: `\`${basePath}.replayId\` must be a non-empty string.`,
        });
      }
      if (!isCompatibleWireVersion(input.wireVersion)) {
        issues.push({
          severity: "error",
          path: `${basePath}.wireVersion`,
          message: `Unsupported replay wireVersion ${JSON.stringify(input.wireVersion)} (expected "${PROTOCOL_WIRE_VERSION}").`,
        });
      }
      const closureResult = validateEnvClosure(input.envClosure, `${basePath}.envClosure`);
      issues.push(...closureResult.issues);
      break;
    }

    case "iframe": {
      if (!isNonNegativeSafeInteger(input.seq)) {
        issues.push({
          severity: "error",
          path: `${basePath}.seq`,
          message: `\`${basePath}.seq\` must be a non-negative integer.`,
        });
      }
      validateIframeFields(input, basePath, issues, REPLAY_IFRAME_EXTRA_KEYS);
      break;
    }

    case "pframe": {
      if (!isNonNegativeSafeInteger(input.seq)) {
        issues.push({
          severity: "error",
          path: `${basePath}.seq`,
          message: `\`${basePath}.seq\` must be a non-negative integer.`,
        });
      }
      validatePframeFields(input, basePath, issues);
      break;
    }

    case "input": {
      if (!isNonNegativeSafeInteger(input.seq)) {
        issues.push({
          severity: "error",
          path: `${basePath}.seq`,
          message: `\`${basePath}.seq\` must be a non-negative integer.`,
        });
      }
      if (!isNonNegativeSafeInteger(input.tick)) {
        issues.push({
          severity: "error",
          path: `${basePath}.tick`,
          message: `\`${basePath}.tick\` must be a non-negative integer.`,
        });
      }
      if (!isNonNegativeSafeInteger(input.seat)) {
        issues.push({
          severity: "error",
          path: `${basePath}.seat`,
          message: `\`${basePath}.seat\` must be a non-negative integer.`,
        });
      }
      if (typeof input.action !== "string" || input.action.trim().length === 0) {
        issues.push({
          severity: "error",
          path: `${basePath}.action`,
          message: `\`${basePath}.action\` must be a non-empty string.`,
        });
      }
      if (!isJsonObject(input.data)) {
        issues.push({
          severity: "error",
          path: `${basePath}.data`,
          message: `\`${basePath}.data\` must be a JSON object.`,
        });
      }
      break;
    }

    case "env_patch": {
      if (!isNonNegativeSafeInteger(input.seq)) {
        issues.push({
          severity: "error",
          path: `${basePath}.seq`,
          message: `\`${basePath}.seq\` must be a non-negative integer.`,
        });
      }
      if (!isNonNegativeSafeInteger(input.tick)) {
        issues.push({
          severity: "error",
          path: `${basePath}.tick`,
          message: `\`${basePath}.tick\` must be a non-negative integer.`,
        });
      }
      if (!isJsonObject(input.patch)) {
        issues.push({
          severity: "error",
          path: `${basePath}.patch`,
          message: `\`${basePath}.patch\` must be a JSON object.`,
        });
      }
      break;
    }

    case "assert": {
      if (!isNonNegativeSafeInteger(input.seq)) {
        issues.push({
          severity: "error",
          path: `${basePath}.seq`,
          message: `\`${basePath}.seq\` must be a non-negative integer.`,
        });
      }
      if (!isNonNegativeSafeInteger(input.tick)) {
        issues.push({
          severity: "error",
          path: `${basePath}.tick`,
          message: `\`${basePath}.tick\` must be a non-negative integer.`,
        });
      }
      if (!isReplayAssertTarget(input.target)) {
        issues.push({
          severity: "error",
          path: `${basePath}.target`,
          message: '`target` must be "state" or "telemetry".',
        });
      }
      if (typeof input.path !== "string" || input.path.trim().length === 0) {
        issues.push({
          severity: "error",
          path: `${basePath}.path`,
          message: `\`${basePath}.path\` must be a non-empty property path.`,
        });
      }
      if (!("equals" in input) || !isJsonValue(input.equals)) {
        issues.push({
          severity: "error",
          path: `${basePath}.equals`,
          message: `\`${basePath}.equals\` must be a valid JSON value.`,
        });
      }
      break;
    }

    default: {
      issues.push({
        severity: "error",
        path: `${basePath}.recordType`,
        message: `Unsupported replay recordType ${JSON.stringify(input.recordType)}.`,
      });
    }
  }

  if (issues.some((issue) => issue.severity === "error")) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    issues,
    value: input as unknown as ReplayTapeRecord,
  };
}

/**
 * Serializes a sequence of replay records into human-diffable `.repro.jsonl` NDJSON format.
 * Requires the first record to be a valid `"header"` record and subsequent records to have strictly increasing `seq`.
 */
export function serializeReplayTapeNdjson(records: readonly ReplayTapeRecord[]): string {
  if (records.length === 0 || records[0]?.recordType !== "header") {
    throw new Error('Replay tape must begin with a `recordType: "header"` record.');
  }

  let prevSeq = -1;
  const lines: string[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const validation = validateReplayRecord(record, `records[${i}]`);
    if (!validation.valid || !validation.value) {
      const msg = validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
      throw new Error(`Invalid replay tape record at index ${i}: ${msg}`);
    }
    if (i > 0) {
      if (validation.value.recordType === "header") {
        throw new Error(`Duplicate "header" record at index ${i}.`);
      }
      if (validation.value.seq <= prevSeq) {
        throw new Error(
          `Replay record seq must increase strictly (got seq ${validation.value.seq} after ${prevSeq} at index ${i}).`,
        );
      }
      prevSeq = validation.value.seq;
    }
    lines.push(JSON.stringify(validation.value));
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Parses and validates an NDJSON (`.repro.jsonl`) replay or input-tape stream.
 * Blank lines and `#`-prefixed comment lines are ignored.
 */
export function parseReplayTapeNdjson(ndjson: string): ReplayTapeParseResult {
  const issues: ProtocolValidationIssue[] = [];
  const records: ReplayTapeRecord[] = [];
  let header: ReplayHeaderRecord | undefined;
  let sawFirstRecord = false;
  let prevSeq = -1;

  const rawLines = ndjson.split(/\r?\n/);
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNumber = idx + 1;
    const trimmed = (rawLines[idx] ?? "").trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      issues.push({
        severity: "error",
        path: `line[${lineNumber}]`,
        line: lineNumber,
        message: `Invalid JSON on line ${lineNumber}: ${error instanceof Error ? error.message : String(error)}`,
      });
      sawFirstRecord = true;
      continue;
    }

    const rawRecordType = isPlainObject(parsed) ? parsed.recordType : undefined;
    const isFirstRecord = !sawFirstRecord;
    sawFirstRecord = true;

    if (isFirstRecord && rawRecordType !== "header") {
      issues.push({
        severity: "error",
        path: `line[${lineNumber}].recordType`,
        line: lineNumber,
        message: 'First non-empty replay tape record must have `recordType: "header"`.',
      });
    } else if (!isFirstRecord && rawRecordType === "header") {
      issues.push({
        severity: "error",
        path: `line[${lineNumber}].recordType`,
        line: lineNumber,
        message: 'Duplicate `recordType: "header"` record in replay tape.',
      });
      continue;
    }

    const result = validateReplayRecord(parsed, `line[${lineNumber}]`);
    for (const issue of result.issues) {
      issues.push({ ...issue, line: lineNumber });
    }
    if (!result.valid || !result.value) {
      continue;
    }

    const record = result.value;
    if (record.recordType === "header") {
      header = record;
      records.push(record);
      continue;
    }

    if (record.seq <= prevSeq) {
      issues.push({
        severity: "error",
        path: `line[${lineNumber}].seq`,
        line: lineNumber,
        message: `Replay record \`seq\` must increase strictly (got ${record.seq} after ${prevSeq}).`,
      });
      continue;
    }

    prevSeq = record.seq;
    records.push(record);
  }

  if (!sawFirstRecord && issues.length === 0) {
    issues.push({
      severity: "error",
      path: "$",
      message: 'Replay tape is empty (expected at least a `recordType: "header"` line).',
    });
  }

  const valid = !issues.some((issue) => issue.severity === "error") && header !== undefined;
  return {
    valid,
    issues,
    ...(header ? { header } : {}),
    records,
  };
}

/**
 * Finds the nearest recorded keyframe (`iframe`) at or before `targetTick` for fast replay seeking.
 */
export function findNearestIframe(
  records: readonly ReplayTapeRecord[],
  targetTick: number,
): ReplayIframeRecord | undefined {
  if (!isNonNegativeSafeInteger(targetTick)) {
    return undefined;
  }

  let best: ReplayIframeRecord | undefined;
  for (const record of records) {
    if (record.recordType !== "iframe") {
      continue;
    }
    if (record.tick <= targetTick && (best === undefined || record.tick >= best.tick)) {
      best = record;
    }
  }
  return best;
}
