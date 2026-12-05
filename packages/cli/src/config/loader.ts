import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type ConfigValidationResult, type SceneShardConfig, validateConfig } from "./schema.js";

export const DEFAULT_CONFIG_FILES = [
  "sceneshard.config.ts",
  "sceneshard.config.mts",
  "sceneshard.config.js",
  "sceneshard.config.mjs",
] as const;

export interface LoadedConfigResult {
  /** Absolute path to the discovered configuration file. */
  path: string;
  /** Raw exported default (or module) value prior to validation. */
  raw: unknown;
  /** Runtime validation result. */
  validation: ConfigValidationResult;
  /** Validated config if `validation.valid` is `true`. */
  config?: SceneShardConfig;
}

const FALLBACK_SDK_DATA_URL = `data:text/javascript,${encodeURIComponent(
  "export function defineConfig(config) { return config; }\n",
)}`;

/**
 * Resolves the `sceneshard` package entry URL so `import { defineConfig } from "sceneshard"`
 * inside a Godot project's `sceneshard.config.ts` works even when the project has no `node_modules`.
 */
function resolveSelfSdkUrl(): string {
  const siblingIndex = new URL("../index.js", import.meta.url);
  if (siblingIndex.protocol === "file:" && existsSync(fileURLToPath(siblingIndex))) {
    return siblingIndex.href;
  }
  return FALLBACK_SDK_DATA_URL;
}

/**
 * Finds the first existing SceneShard configuration file in `cwd`,
 * or resolves an explicit `configFile` path.
 */
export function findConfigFile(cwd: string, configFile?: string): string | null {
  if (configFile) {
    const resolved = isAbsolute(configFile) ? configFile : resolve(cwd, configFile);
    return existsSync(resolved) ? resolved : null;
  }

  for (const filename of DEFAULT_CONFIG_FILES) {
    const candidate = join(cwd, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function isTypeScriptFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return ext === ".ts" || ext === ".mts" || ext === ".cts";
}

function isAsyncModuleError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ERR_REQUIRE_ASYNC_MODULE"
  );
}

/**
 * Dynamically loads and validates a `sceneshard.config.{ts,mts,js,mjs}` file.
 * Returns `null` when no config file is found (unless an explicit `configFile` was given,
 * in which case an Error is thrown).
 */
export async function loadConfig(
  cwd: string = process.cwd(),
  configFile?: string,
): Promise<LoadedConfigResult | null> {
  const configPath = findConfigFile(cwd, configFile);
  if (!configPath) {
    if (configFile) {
      throw new Error(`Configuration file not found: ${resolve(cwd, configFile)}`);
    }
    return null;
  }

  const selfSdkUrl = resolveSelfSdkUrl();
  const features = process.features as { typescript?: string | boolean };
  const hasNativeTsStrip = Boolean(features.typescript);
  const configFileUrl = pathToFileURL(configPath).href;
  const cacheBustUrl = `${configFileUrl}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "sceneshard") {
        return {
          url: selfSdkUrl,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (!hasNativeTsStrip && url.startsWith("file://")) {
        const cleanUrl = url.split("?")[0] ?? url;
        const localPath = fileURLToPath(cleanUrl);
        if (isTypeScriptFile(localPath)) {
          const source = readFileSync(localPath, "utf8");
          const stripped = stripTypeScriptTypes(source, { mode: "strip" });
          return {
            format: "module",
            source: stripped,
            shortCircuit: true,
          };
        }
      }
      return nextLoad(url, context);
    },
  });

  try {
    let imported: Record<string, unknown>;
    const req = createRequire(import.meta.url);
    try {
      delete req.cache[configPath];
      imported = req(configPath) as Record<string, unknown>;
    } catch (error) {
      if (!isAsyncModuleError(error)) {
        throw error;
      }
      imported = (await import(/* @vite-ignore */ cacheBustUrl)) as Record<string, unknown>;
    }

    const raw =
      typeof imported === "object" && imported !== null && "default" in imported
        ? imported.default
        : imported;
    const validation = validateConfig(raw);

    return {
      path: configPath,
      raw,
      validation,
      ...(validation.config ? { config: validation.config } : {}),
    };
  } finally {
    hook.deregister();
  }
}
