export interface ParsedReleaseTag {
  slug: string;
  packageDir: string;
  expectedName: string;
  expectedVersion: string;
}

export interface ParsedPackageInput {
  slug: string;
  packageDir: string;
  expectedName: string;
}

export interface ResolveReleaseTargetOptions {
  repoRoot: string;
  eventName: string;
  releaseTag?: string;
  packageInput?: string;
}

export interface ResolvedReleaseTarget {
  slug: string;
  packageDir: string;
  packageName: string;
  packageVersion: string;
}

export function parseReleaseTag(rawTag: string): ParsedReleaseTag;
export function parsePackageInput(rawInput?: string): ParsedPackageInput;
export function resolveReleaseTarget(options: ResolveReleaseTargetOptions): ResolvedReleaseTarget;
