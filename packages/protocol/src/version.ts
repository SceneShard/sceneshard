/**
 * Package SemVer version for `@sceneshard/protocol`.
 */
export const PROTOCOL_PACKAGE_VERSION = "0.0.1";

/**
 * Coupled `Pre-1.0` wire framing version shared between `@sceneshard/protocol`,
 * local CLI loopback tooling, and `addons/sceneshard/`.
 */
export const PROTOCOL_WIRE_VERSION = "0.1.0-pre.1";

/**
 * Session capability roles assigned to a connected client by a room or local development loopback,
 * ordered from highest privilege to lowest.
 */
export const SHARD_ROLES = ["developer", "qa", "playtester", "player"] as const;
export type ShardRole = (typeof SHARD_ROLES)[number];

const ROLE_RANK: Record<ShardRole, number> = {
  developer: 3,
  qa: 2,
  playtester: 1,
  player: 0,
};

export function isShardRole(value: unknown): value is ShardRole {
  return typeof value === "string" && (SHARD_ROLES as readonly string[]).includes(value);
}

/**
 * Returns `true` when `actual` holds at least the privileges of `required`.
 */
export function hasMinimumRole(actual: ShardRole, required: ShardRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

/**
 * Under `Pre-1.0` coupled framing, wire peers must match `PROTOCOL_WIRE_VERSION` exactly.
 */
export function isCompatibleWireVersion(
  wireVersion: unknown,
  expected: string = PROTOCOL_WIRE_VERSION,
): wireVersion is string {
  return typeof wireVersion === "string" && wireVersion === expected;
}
