import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface GitIgnoreEvaluation {
  /** Whether the path lies inside the discovered Git worktree root. */
  insideWorktree: boolean;
  /** Path relative to the Git worktree root using POSIX `/` separators (when `insideWorktree` is `true`). */
  worktreeRelativePath?: string;
  /** Whether the path is ignored by `.git/info/exclude` or hierarchical `.gitignore` files. */
  ignored: boolean;
}

interface GitignoreRule {
  /** Directory relative to worktree root where this `.gitignore` lives (`""` for root). */
  baseRelDir: string;
  negated: boolean;
  directoryOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

/**
 * Walks up from `startDir` to locate the enclosing Git worktree root (supporting both
 * standard `.git/` directories and linked-worktree / submodule `.git` files).
 * Returns `null` when `startDir` is not inside a Git repository.
 */
export function findGitWorktreeRoot(startDir: string): string | null {
  let current = resolve(startDir);

  while (true) {
    const dotGit = join(current, ".git");
    if (existsSync(dotGit)) {
      try {
        const stat = statSync(dotGit);
        if (stat.isDirectory() || stat.isFile()) {
          return current;
        }
      } catch {
        // Ignore unreadable `.git` candidates and continue walking upward.
      }
    }

    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function resolveGitInfoExcludePath(gitRoot: string): string | null {
  const dotGit = join(gitRoot, ".git");
  try {
    const stat = statSync(dotGit);
    if (stat.isDirectory()) {
      const excludePath = join(dotGit, "info", "exclude");
      return existsSync(excludePath) ? excludePath : null;
    }

    if (stat.isFile()) {
      const content = readFileSync(dotGit, "utf8");
      const match = /^gitdir:\s*(.+)$/m.exec(content);
      if (!match?.[1]) {
        return null;
      }
      const gitDir = resolve(gitRoot, match[1].trim());
      const directExclude = join(gitDir, "info", "exclude");
      if (existsSync(directExclude)) {
        return directExclude;
      }

      const commonDirFile = join(gitDir, "commondir");
      if (existsSync(commonDirFile)) {
        const commonDir = resolve(gitDir, readFileSync(commonDirFile, "utf8").trim());
        const commonExclude = join(commonDir, "info", "exclude");
        if (existsSync(commonExclude)) {
          return commonExclude;
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Resolves `realpathSync` on the deepest existing ancestor of `targetPath` while
 * preserving any non-existent trailing path segments (e.g. an unexported `build/web` directory).
 */
function resolveRealPathPreservingMissingSuffix(targetPath: string): string {
  const resolved = resolve(targetPath);
  const suffixSegments: string[] = [];
  let current = resolved;

  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return resolved;
    }
    suffixSegments.unshift(basename(current));
    current = parent;
  }

  try {
    const realBase = realpathSync(current);
    return suffixSegments.length > 0 ? join(realBase, ...suffixSegments) : realBase;
  } catch {
    return resolved;
  }
}

/**
 * Computes the POSIX-normalized path of `targetPath` relative to `gitRoot`,
 * returning `null` if `targetPath` lies outside `gitRoot`.
 */
export function toWorktreeRelativePosixPath(gitRoot: string, targetPath: string): string | null {
  const absRoot = resolve(gitRoot);
  const absTarget = resolve(targetPath);
  let rel = relative(absRoot, absTarget);

  if (rel.startsWith("..") || isAbsolute(rel)) {
    // Retry after canonicalizing symlinked prefixes (such as macOS /var -> /private/var).
    const realRoot = resolveRealPathPreservingMissingSuffix(absRoot);
    const realTarget = resolveRealPathPreservingMissingSuffix(absTarget);
    rel = relative(realRoot, realTarget);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      return null;
    }
  }

  if (rel === "") {
    return "";
  }

  return rel.split(sep).join("/").replace(/\/+$/, "");
}

function isEscapedAt(str: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && str[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function stripUnescapedTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " " && !isEscapedAt(line, end - 1)) {
    end--;
  }
  return line.slice(0, end);
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

function compileGitignoreGlob(pattern: string): RegExp | null {
  let regex = "^";
  let i = 0;

  while (i < pattern.length) {
    if (pattern.startsWith("/**/", i)) {
      regex += "/(?:.+/)?";
      i += 4;
      continue;
    }
    if (i === 0 && pattern.startsWith("**/", 0)) {
      regex += "(?:.+/)?";
      i += 3;
      continue;
    }
    if (i === pattern.length - 3 && pattern.endsWith("/**")) {
      regex += "/.+";
      i += 3;
      continue;
    }
    if (pattern.startsWith("**", i)) {
      regex += ".*";
      i += 2;
      continue;
    }

    const ch = pattern[i];
    if (ch === undefined) {
      break;
    }

    if (ch === "\\") {
      const next = pattern[i + 1];
      if (next !== undefined) {
        regex += escapeRegexChar(next);
        i += 2;
      } else {
        regex += "\\\\";
        i += 1;
      }
      continue;
    }

    if (ch === "*") {
      regex += "[^/]*";
      i += 1;
      continue;
    }

    if (ch === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }

    if (ch === "[") {
      let closeIdx = i + 1;
      if (closeIdx < pattern.length && (pattern[closeIdx] === "!" || pattern[closeIdx] === "^")) {
        closeIdx++;
      }
      if (closeIdx < pattern.length && pattern[closeIdx] === "]") {
        closeIdx++;
      }
      while (closeIdx < pattern.length) {
        if (pattern[closeIdx] === "]" && !isEscapedAt(pattern, closeIdx)) {
          break;
        }
        closeIdx++;
      }

      if (closeIdx < pattern.length && pattern[closeIdx] === "]") {
        let inner = pattern.slice(i + 1, closeIdx);
        if (inner.startsWith("!")) {
          inner = `^${inner.slice(1)}`;
        } else if (inner.startsWith("^")) {
          inner = `\\^${inner.slice(1)}`;
        }
        try {
          // Validate character class syntax before embedding
          new RegExp(`[${inner}]`);
          regex += `(?!\\/)[${inner}]`;
          i = closeIdx + 1;
          continue;
        } catch {
          // Fall through and treat `[` as a literal character
        }
      }

      regex += "\\[";
      i += 1;
      continue;
    }

    regex += escapeRegexChar(ch);
    i += 1;
  }

  regex += "$";

  try {
    return new RegExp(regex);
  } catch {
    return null;
  }
}

/**
 * Parses a `.gitignore` (or `.git/info/exclude`) file's text into compiled rules
 * scoped to `baseRelDir` (POSIX path relative to the Git worktree root, `""` for root).
 */
export function parseGitignoreRules(content: string, baseRelDir = ""): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  const normalizedBase = baseRelDir.replace(/^\/+|\/+$/g, "");

  for (const rawLine of content.split(/\r?\n/)) {
    if (rawLine.length === 0 || rawLine.startsWith("#")) {
      continue;
    }

    let line = stripUnescapedTrailingSpaces(rawLine);
    if (line.length === 0) {
      continue;
    }

    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    }
    if (line.length === 0) {
      continue;
    }

    let directoryOnly = false;
    if (line.endsWith("/") && !isEscapedAt(line, line.length - 1)) {
      directoryOnly = true;
      while (line.endsWith("/") && !isEscapedAt(line, line.length - 1)) {
        line = line.slice(0, -1);
      }
    }
    if (line.length === 0) {
      continue;
    }

    const anchored = line.includes("/");
    if (line.startsWith("/")) {
      line = line.slice(1);
    }
    if (line.length === 0) {
      continue;
    }

    const regex = compileGitignoreGlob(line);
    if (!regex) {
      continue;
    }

    rules.push({
      baseRelDir: normalizedBase,
      negated,
      directoryOnly,
      anchored,
      regex,
    });
  }

  return rules;
}

function matchesRule(rule: GitignoreRule, candidateRelPath: string, isDir: boolean): boolean {
  if (rule.directoryOnly && !isDir) {
    return false;
  }

  let subPath: string;
  if (rule.baseRelDir === "") {
    subPath = candidateRelPath;
  } else if (candidateRelPath.startsWith(`${rule.baseRelDir}/`)) {
    subPath = candidateRelPath.slice(rule.baseRelDir.length + 1);
  } else {
    return false;
  }

  if (subPath.length === 0) {
    return false;
  }

  if (rule.anchored) {
    return rule.regex.test(subPath);
  }

  const slashIdx = subPath.lastIndexOf("/");
  const base = slashIdx >= 0 ? subPath.slice(slashIdx + 1) : subPath;
  return rule.regex.test(base);
}

function readRulesIfExists(filePath: string, baseRelDir: string): GitignoreRule[] {
  if (!existsSync(filePath)) {
    return [];
  }
  try {
    return parseGitignoreRules(readFileSync(filePath, "utf8"), baseRelDir);
  } catch {
    return [];
  }
}

/**
 * Evaluates whether `targetPath` is ignored inside `gitRoot` using `.git/info/exclude`
 * and hierarchical `.gitignore` files from `gitRoot` down to `dirname(targetPath)`.
 * Honors Git's parent-directory exclusion rule (an excluded parent directory cannot
 * have descendants re-included unless the directory itself is un-ignored).
 */
export function evaluateGitIgnore(
  gitRoot: string,
  targetPath: string,
  options?: { isDirectory?: boolean },
): GitIgnoreEvaluation {
  const relPosix = toWorktreeRelativePosixPath(gitRoot, targetPath);
  if (relPosix === null) {
    return { insideWorktree: false, ignored: false };
  }

  if (relPosix === "") {
    return { insideWorktree: true, worktreeRelativePath: "", ignored: false };
  }

  const segments = relPosix.split("/");
  const rulesByDepth: GitignoreRule[][] = [];

  // Depth 0: worktree root (.git/info/exclude + <gitRoot>/.gitignore)
  const rootRules: GitignoreRule[] = [];
  const infoExclude = resolveGitInfoExcludePath(gitRoot);
  if (infoExclude) {
    rootRules.push(...readRulesIfExists(infoExclude, ""));
  }
  rootRules.push(...readRulesIfExists(join(gitRoot, ".gitignore"), ""));
  rulesByDepth.push(rootRules);

  // Intermediate directories (depth 1 .. segments.length - 1)
  for (let d = 1; d < segments.length; d++) {
    const dirRel = segments.slice(0, d).join("/");
    const dirFs = join(gitRoot, ...segments.slice(0, d), ".gitignore");
    rulesByDepth.push(readRulesIfExists(dirFs, dirRel));
  }

  for (let i = 0; i < segments.length; i++) {
    const prefix = segments.slice(0, i + 1).join("/");
    const isFinal = i === segments.length - 1;
    const isDir = isFinal ? Boolean(options?.isDirectory) : true;

    let ignored = false;
    for (let d = 0; d <= i; d++) {
      const levelRules = rulesByDepth[d];
      if (!levelRules) {
        continue;
      }
      for (const rule of levelRules) {
        if (matchesRule(rule, prefix, isDir)) {
          ignored = !rule.negated;
        }
      }
    }

    if (ignored && !isFinal) {
      return {
        insideWorktree: true,
        worktreeRelativePath: relPosix,
        ignored: true,
      };
    }

    if (isFinal) {
      return {
        insideWorktree: true,
        worktreeRelativePath: relPosix,
        ignored,
      };
    }
  }

  return {
    insideWorktree: true,
    worktreeRelativePath: relPosix,
    ignored: false,
  };
}

/**
 * Checks whether a Godot Web export directory (`exportDirPath`) is effectively ignored in Git —
 * either because the directory itself (or an ancestor) is ignored, or because exported `.wasm`
 * and `.pck` binaries inside it are ignored (e.g. via `build/web/*` or `*.wasm` + `*.pck`).
 */
export function evaluateExportDirGitIgnore(
  gitRoot: string,
  exportDirPath: string,
): GitIgnoreEvaluation {
  const dirEval = evaluateGitIgnore(gitRoot, exportDirPath, { isDirectory: true });
  if (!dirEval.insideWorktree || dirEval.ignored) {
    return dirEval;
  }

  const wasmIgnored = evaluateGitIgnore(gitRoot, join(exportDirPath, "index.wasm"), {
    isDirectory: false,
  }).ignored;
  const pckIgnored = evaluateGitIgnore(gitRoot, join(exportDirPath, "index.pck"), {
    isDirectory: false,
  }).ignored;

  return {
    ...dirEval,
    ignored: wasmIgnored && pckIgnored,
  };
}
