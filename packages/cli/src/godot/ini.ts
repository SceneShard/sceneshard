export type GodotValue = string | number | boolean | null | string[];

export interface GodotIniDocument {
  /** Key/value pairs appearing before the first `[section]` header (e.g. `config_version=5`). */
  root: Record<string, GodotValue>;
  /** Sections keyed by section name (e.g. `"application"`, `"preset.0"`, `"preset.0.options"`). */
  sections: Record<string, Record<string, GodotValue>>;
}

function unescapeGodotString(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1];
      i++;
      switch (next) {
        case '"':
          out += '"';
          break;
        case "\\":
          out += "\\";
          break;
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        default:
          out += `\\${next}`;
          break;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Checks whether a quoted string literal starting at `"` is complete (closed by an unescaped `"`).
 */
function isClosedQuotedString(value: string): boolean {
  if (!value.startsWith('"')) {
    return true;
  }
  let escaped = false;
  for (let i = 1; i < value.length; i++) {
    const ch = value[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      return i === value.length - 1;
    }
  }
  return false;
}

/**
 * Parses a comma-separated list of quoted strings inside `PackedStringArray(...)` or `PoolStringArray(...)`.
 */
function parseStringArrayArgs(inner: string): string[] {
  const result: string[] = [];
  let i = 0;

  while (i < inner.length) {
    while (i < inner.length && (inner[i] === " " || inner[i] === "\t" || inner[i] === ",")) {
      i++;
    }
    if (i >= inner.length) {
      break;
    }

    if (inner[i] === '"') {
      i++;
      let raw = "";
      let escaped = false;
      while (i < inner.length) {
        const ch = inner[i];
        if (escaped) {
          raw += `\\${ch}`;
          escaped = false;
          i++;
          continue;
        }
        if (ch === "\\") {
          escaped = true;
          i++;
          continue;
        }
        if (ch === '"') {
          i++;
          break;
        }
        raw += ch;
        i++;
      }
      result.push(unescapeGodotString(raw));
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== ",") {
        i++;
      }
      const token = inner.slice(start, i).trim();
      if (token.length > 0) {
        result.push(token);
      }
    }
  }

  return result;
}

/**
 * Parses a single Godot ConfigFile literal value.
 */
export function parseGodotValue(rawValue: string): GodotValue {
  const trimmed = rawValue.trim();

  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  if (trimmed === "null") {
    return null;
  }

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeGodotString(trimmed.slice(1, -1));
  }

  const arrayMatch = /^(?:PackedStringArray|PoolStringArray)\(([\s\S]*)\)$/.exec(trimmed);
  if (arrayMatch?.[1] !== undefined) {
    return parseStringArrayArgs(arrayMatch[1]);
  }

  if (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    const parsed = Number(trimmed);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }

  return trimmed;
}

/**
 * Parses Godot ConfigFile / INI files (`project.godot`, `export_presets.cfg`),
 * supporting multiline quoted strings, comments, and `PackedStringArray(...)` values.
 */
export function parseGodotIni(content: string): GodotIniDocument {
  const root: Record<string, GodotValue> = {};
  const sections: Record<string, Record<string, GodotValue>> = {};
  let currentTarget: Record<string, GodotValue> = root;

  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (trimmed.length === 0 || trimmed.startsWith(";") || trimmed.startsWith("#")) {
      continue;
    }

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const sectionName = trimmed.slice(1, -1).trim();
      if (sectionName.length > 0) {
        let existing = sections[sectionName];
        if (!existing) {
          existing = {};
          sections[sectionName] = existing;
        }
        currentTarget = existing;
      }
      continue;
    }

    const eqIndex = rawLine.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }

    const key = rawLine.slice(0, eqIndex).trim();
    if (key.length === 0) {
      continue;
    }

    let rawValue = rawLine.slice(eqIndex + 1).trim();

    // Handle multiline quoted string values (common in export_presets.cfg e.g. html/head_include)
    if (rawValue.startsWith('"') && !isClosedQuotedString(rawValue)) {
      while (i + 1 < lines.length && !isClosedQuotedString(rawValue)) {
        i++;
        rawValue += `\n${lines[i] ?? ""}`;
      }
    }

    currentTarget[key] = parseGodotValue(rawValue);
  }

  return { root, sections };
}
