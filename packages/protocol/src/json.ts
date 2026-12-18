export type JsonPrimitive = boolean | number | string | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonArray = JsonValue[];

export type ProtocolValidationSeverity = "error" | "warning";

export interface ProtocolValidationIssue {
  severity: ProtocolValidationSeverity;
  path: string;
  message: string;
  line?: number;
}

export interface ProtocolValidationResult<T> {
  valid: boolean;
  issues: ProtocolValidationIssue[];
  value?: T;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isJsonValue(value: unknown, maxDepth = 32): value is JsonValue {
  if (maxDepth < 0) {
    return false;
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every((item) => isJsonValue(item, maxDepth - 1));
  }
  if (isPlainObject(value)) {
    return Object.values(value).every((entry) => isJsonValue(entry, maxDepth - 1));
  }
  return false;
}

export function isJsonObject(value: unknown, maxDepth = 32): value is JsonObject {
  return isPlainObject(value) && isJsonValue(value, maxDepth);
}

/**
 * Deterministically serializes a JSON value with lexicographically sorted object keys
 * and `-0` normalized to `0`, suitable for reproducible `EnvClosure` hashing across runtimes.
 */
export function canonicalizeJson(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Cannot canonicalize non-finite JSON number.");
    }
    const normalized = Object.is(value, -0) ? 0 : value;
    return JSON.stringify(normalized);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = keys.map((key) => {
    const entry = value[key];
    if (entry === undefined) {
      throw new TypeError(`Cannot canonicalize undefined property "${key}".`);
    }
    return `${JSON.stringify(key)}:${canonicalizeJson(entry)}`;
  });
  return `{${pairs.join(",")}}`;
}
