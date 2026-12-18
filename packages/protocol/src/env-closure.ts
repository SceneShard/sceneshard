import {
  canonicalizeJson,
  isJsonObject,
  isNonNegativeSafeInteger,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  type ProtocolValidationIssue,
  type ProtocolValidationResult,
} from "./json.js";

export type EnvFlagScalar = boolean | number | string;

export interface EnvFlagEvaluation {
  value: EnvFlagScalar;
  variant?: string;
}

export interface EnvParticipant {
  /** Zero-based seat index in the session. */
  seat: number;
  /** Optional non-PII entitlement claim keys active for this seat (e.g. `"founder_pack"`). */
  claims?: string[];
  /** Optional content hash of the seat's starting loadout or deck. */
  loadoutHash?: string;
  /** Optional game-defined non-PII starting seat properties (e.g. `{ rankTier: "gold" }`). */
  simProps?: JsonObject;
}

/**
 * Immutable session environment snapshot frozen at session start (`t = 0`),
 * read by `ShardContext` in `addons/sceneshard/` and local development fixtures.
 * Never store credentials, tokens, or personal data inside `EnvClosure`.
 */
export interface EnvClosure {
  schemaVersion: 1;
  /** Immutable build identifier (`buildSha`). */
  buildSha: string;
  /** Optional game rules version string. */
  rulesVersion?: string;
  /** Optional session PRNG seed string when exposed to the client or local test fixture. */
  seed?: string;
  /** Frozen virtual clock start timestamp in UTC milliseconds (`ShardContext.now()` epoch). */
  epochMs: number;
  /** Evaluated feature flags frozen at session start. */
  flags: Record<string, EnvFlagEvaluation>;
  /** Session-scoped non-PII entitlement claims (`ShardContext.has_claim()`). */
  claims?: string[];
  /** Game-defined match configuration dictionary. */
  matchConfig?: JsonObject;
  /** Ordered seat descriptors frozen at session start. */
  participants: EnvParticipant[];
}

const ALLOWED_CLOSURE_KEYS = new Set([
  "schemaVersion",
  "buildSha",
  "rulesVersion",
  "seed",
  "epochMs",
  "flags",
  "claims",
  "matchConfig",
  "participants",
]);

const ALLOWED_FLAG_KEYS = new Set(["value", "variant"]);
const ALLOWED_PARTICIPANT_KEYS = new Set(["seat", "claims", "loadoutHash", "simProps"]);

/**
 * Denylist catching accidental inclusion of credentials or raw PII inside `EnvClosure` bags.
 */
const SENSITIVE_KEY_PATTERN =
  /(?:^|[_-])(password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|authorization|cookie|email|phone|ssn)(?:$|[_-])/i;

const CLAIM_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;

function scanForSensitiveKeys(
  value: JsonValue,
  currentPath: string,
  issues: ProtocolValidationIssue[],
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item !== undefined) {
        scanForSensitiveKeys(item, `${currentPath}[${i}]`, issues);
      }
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      const entryPath = `${currentPath}.${key}`;
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        issues.push({
          severity: "error",
          path: entryPath,
          message: `Sensitive or PII-like key "${key}" is prohibited inside EnvClosure.`,
        });
      }
      if (entry !== undefined) {
        scanForSensitiveKeys(entry as JsonValue, entryPath, issues);
      }
    }
  }
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  issues: ProtocolValidationIssue[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      const path = prefix ? `${prefix}.${key}` : key;
      issues.push({
        severity: "error",
        path,
        message: `Unknown EnvClosure property "${path}".`,
      });
    }
  }
}

function validateClaimsList(
  claims: unknown,
  path: string,
  issues: ProtocolValidationIssue[],
): void {
  if (!Array.isArray(claims)) {
    issues.push({
      severity: "error",
      path,
      message: `\`${path}\` must be an array of non-PII claim identifiers.`,
    });
    return;
  }
  for (let i = 0; i < claims.length; i += 1) {
    const claim = claims[i];
    if (
      typeof claim !== "string" ||
      !CLAIM_KEY_PATTERN.test(claim) ||
      SENSITIVE_KEY_PATTERN.test(claim) ||
      claim.includes("@")
    ) {
      issues.push({
        severity: "error",
        path: `${path}[${i}]`,
        message: `\`${path}[${i}]\` must be a valid non-PII claim slug (e.g. "founder_pack").`,
      });
    }
  }
}

/**
 * Validates an arbitrary runtime value as a frozen `EnvClosure` (`schemaVersion: 1`).
 */
export function validateEnvClosure(
  input: unknown,
  basePath = "envClosure",
): ProtocolValidationResult<EnvClosure> {
  const issues: ProtocolValidationIssue[] = [];

  if (!isPlainObject(input)) {
    issues.push({
      severity: "error",
      path: basePath,
      message: `\`${basePath}\` must be a plain object.`,
    });
    return { valid: false, issues };
  }

  checkUnknownKeys(input, ALLOWED_CLOSURE_KEYS, basePath, issues);

  if (input.schemaVersion !== 1) {
    issues.push({
      severity: "error",
      path: `${basePath}.schemaVersion`,
      message: `\`${basePath}.schemaVersion\` must be \`1\`.`,
    });
  }

  if (typeof input.buildSha !== "string" || input.buildSha.trim().length === 0) {
    issues.push({
      severity: "error",
      path: `${basePath}.buildSha`,
      message: `\`${basePath}.buildSha\` must be a non-empty build identifier string.`,
    });
  }

  if (
    input.rulesVersion !== undefined &&
    (typeof input.rulesVersion !== "string" || input.rulesVersion.trim().length === 0)
  ) {
    issues.push({
      severity: "error",
      path: `${basePath}.rulesVersion`,
      message: `\`${basePath}.rulesVersion\` must be a non-empty string when provided.`,
    });
  }

  if (
    input.seed !== undefined &&
    (typeof input.seed !== "string" || input.seed.trim().length === 0)
  ) {
    issues.push({
      severity: "error",
      path: `${basePath}.seed`,
      message: `\`${basePath}.seed\` must be a non-empty string when provided.`,
    });
  }

  if (!isNonNegativeSafeInteger(input.epochMs)) {
    issues.push({
      severity: "error",
      path: `${basePath}.epochMs`,
      message: `\`${basePath}.epochMs\` must be a non-negative integer timestamp in milliseconds.`,
    });
  }

  // Validate `flags`
  if (!isPlainObject(input.flags)) {
    issues.push({
      severity: "error",
      path: `${basePath}.flags`,
      message: `\`${basePath}.flags\` must be a plain object mapping flag keys to evaluations.`,
    });
  } else {
    for (const [flagKey, rawEval] of Object.entries(input.flags)) {
      const flagPath = `${basePath}.flags.${flagKey}`;
      if (flagKey.trim().length === 0 || SENSITIVE_KEY_PATTERN.test(flagKey)) {
        issues.push({
          severity: "error",
          path: flagPath,
          message: `Invalid or prohibited flag key "${flagKey}".`,
        });
        continue;
      }
      if (!isPlainObject(rawEval)) {
        issues.push({
          severity: "error",
          path: flagPath,
          message: `\`${flagPath}\` must be an object with \`{ value, variant? }\`.`,
        });
        continue;
      }
      checkUnknownKeys(rawEval, ALLOWED_FLAG_KEYS, flagPath, issues);
      const val = rawEval.value;
      const validScalar =
        typeof val === "boolean" ||
        typeof val === "string" ||
        (typeof val === "number" && Number.isFinite(val));
      if (!validScalar) {
        issues.push({
          severity: "error",
          path: `${flagPath}.value`,
          message: `\`${flagPath}.value\` must be a boolean, finite number, or string.`,
        });
      }
      if (
        rawEval.variant !== undefined &&
        (typeof rawEval.variant !== "string" || rawEval.variant.trim().length === 0)
      ) {
        issues.push({
          severity: "error",
          path: `${flagPath}.variant`,
          message: `\`${flagPath}.variant\` must be a non-empty string when provided.`,
        });
      }
    }
  }

  if (input.claims !== undefined) {
    validateClaimsList(input.claims, `${basePath}.claims`, issues);
  }

  if (input.matchConfig !== undefined) {
    if (!isJsonObject(input.matchConfig)) {
      issues.push({
        severity: "error",
        path: `${basePath}.matchConfig`,
        message: `\`${basePath}.matchConfig\` must be a JSON-serializable plain object.`,
      });
    } else {
      scanForSensitiveKeys(input.matchConfig, `${basePath}.matchConfig`, issues);
    }
  }

  // Validate `participants`
  if (!Array.isArray(input.participants)) {
    issues.push({
      severity: "error",
      path: `${basePath}.participants`,
      message: `\`${basePath}.participants\` must be an array of seat descriptors.`,
    });
  } else {
    const seenSeats = new Set<number>();
    for (let i = 0; i < input.participants.length; i += 1) {
      const part = input.participants[i];
      const partPath = `${basePath}.participants[${i}]`;
      if (!isPlainObject(part)) {
        issues.push({
          severity: "error",
          path: partPath,
          message: `\`${partPath}\` must be a plain object.`,
        });
        continue;
      }
      checkUnknownKeys(part, ALLOWED_PARTICIPANT_KEYS, partPath, issues);

      if (!isNonNegativeSafeInteger(part.seat)) {
        issues.push({
          severity: "error",
          path: `${partPath}.seat`,
          message: `\`${partPath}.seat\` must be a non-negative integer seat index.`,
        });
      } else if (seenSeats.has(part.seat)) {
        issues.push({
          severity: "error",
          path: `${partPath}.seat`,
          message: `Duplicate participant seat index \`${part.seat}\`.`,
        });
      } else {
        seenSeats.add(part.seat);
      }

      if (part.claims !== undefined) {
        validateClaimsList(part.claims, `${partPath}.claims`, issues);
      }

      if (
        part.loadoutHash !== undefined &&
        (typeof part.loadoutHash !== "string" || part.loadoutHash.trim().length === 0)
      ) {
        issues.push({
          severity: "error",
          path: `${partPath}.loadoutHash`,
          message: `\`${partPath}.loadoutHash\` must be a non-empty string when provided.`,
        });
      }

      if (part.simProps !== undefined) {
        if (!isJsonObject(part.simProps)) {
          issues.push({
            severity: "error",
            path: `${partPath}.simProps`,
            message: `\`${partPath}.simProps\` must be a JSON-serializable plain object.`,
          });
        } else {
          scanForSensitiveKeys(part.simProps, `${partPath}.simProps`, issues);
        }
      }
    }
  }

  if (issues.some((issue) => issue.severity === "error")) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    issues,
    value: input as unknown as EnvClosure,
  };
}

/**
 * Produces a deterministic canonical JSON representation of an `EnvClosure` for hashing.
 */
export function serializeCanonicalEnvClosure(closure: EnvClosure): string {
  return canonicalizeJson(closure as unknown as JsonValue);
}
