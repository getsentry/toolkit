/**
 * Reads the `[plugins]` table of a Gradle version catalog
 * (`gradle/libs.versions.toml`), so the Android wizard can recognize a module
 * that applies a plugin by alias, as `alias(libs.plugins.android.application)`.
 *
 * A line-based read of that one table, not a TOML parser. It understands the
 * plugin notations Gradle documents:
 *
 * ```toml
 * [plugins]
 * android-application = { id = "com.android.application", version.ref = "agp" }
 * kotlin-android = "org.jetbrains.kotlin.android:2.0.0"
 * android-library.id = "com.android.library"
 *
 * [plugins.compose]
 * id = "org.jetbrains.kotlin.plugin.compose"
 * ```
 */

/** Captures a table header, as `plugins` in `[plugins]`; skips `[[arrays]]`. */
const TABLE_HEADER_RE = /^\[([^[\]]+)\]$/;

/** Captures the (possibly dotted or quoted) key and the value of a `key = value` line. */
const KEY_VALUE_RE =
  /^((?:\s*(?:"[^"]*"|'[^']*'|[\w-]+)\s*\.)*\s*(?:"[^"]*"|'[^']*'|[\w-]+))\s*=\s*(.*)$/;

/** Captures one part of a dotted key: a bare key or the text of a quoted key. */
const KEY_PART_RE = /\s*(?:"([^"]*)"|'([^']*)'|([\w-]+))\s*(?:\.|$)/y;

/** Captures a whole string value. */
const STRING_VALUE_RE = /^(?:"([^"]*)"|'([^']*)')$/;

/** Captures the `id` of an inline table, as in `{ id = "x", version.ref = "y" }`. */
const INLINE_ID_RE = /[{,]\s*(?:id|"id"|'id')\s*=\s*(?:"([^"]*)"|'([^']*)')/;

/** Separators Gradle turns into `.` when it generates catalog accessors. */
const ALIAS_SEPARATOR_RE = /[-_.]/g;

/**
 * The accessor path Gradle generates for a catalog alias, or the alias part
 * of an accessor (`android-application` and `android.application` both give
 * `android.application`). Case is kept: `androidApplication` stays as is.
 */
export function normalizeCatalogAlias(alias: string): string {
  return alias.replace(ALIAS_SEPARATOR_RE, ".");
}

/** The line without its `#` comment, keeping `#` inside strings. */
function stripComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      if (char === "\\" && quote === '"') {
        i += 1;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

/** The parts of a dotted key, unquoted (`plugins."a-b"` gives `plugins`, `a-b`). */
function parseKey(key: string): string[] {
  const parts: string[] = [];
  KEY_PART_RE.lastIndex = 0;
  while (KEY_PART_RE.lastIndex < key.length) {
    const match = KEY_PART_RE.exec(key);
    if (!match) {
      return [];
    }
    parts.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return parts;
}

/** The text of a string value, or undefined for any other value. */
function stringValue(value: string): string | undefined {
  const match = STRING_VALUE_RE.exec(value);
  return match ? (match[1] ?? match[2]) : undefined;
}

/**
 * The plugin id of an alias's value: the `id` of an inline table, or the part
 * before the version of an `"id:version"` string.
 */
function pluginIdOf(value: string): string | undefined {
  if (value.startsWith("{")) {
    const match = INLINE_ID_RE.exec(value);
    return match ? (match[1] ?? match[2]) : undefined;
  }
  return stringValue(value)?.split(":")[0];
}

/**
 * The plugin id of each alias in the `[plugins]` table of a version catalog,
 * keyed by the normalized alias ({@link normalizeCatalogAlias}).
 */
export function readCatalogPluginIds(toml: string): Map<string, string> {
  const ids = new Map<string, string>();
  let table: string[] = [];
  for (const raw of toml.split("\n")) {
    const line = stripComment(raw).trim();
    if (!line) {
      continue;
    }
    const header = TABLE_HEADER_RE.exec(line)?.[1];
    if (header !== undefined) {
      table = parseKey(header);
      continue;
    }
    if (line.startsWith("[")) {
      // An array of tables: nothing in it is a plugin.
      table = [];
      continue;
    }
    const keyValue = KEY_VALUE_RE.exec(line);
    if (!keyValue?.[1] || keyValue[2] === undefined) {
      continue;
    }
    const [section, alias, field, ...rest] = [
      ...table,
      ...parseKey(keyValue[1]),
    ];
    if (section !== "plugins" || !alias || rest.length > 0) {
      continue;
    }
    const value = keyValue[2].trim();
    let pluginId: string | undefined;
    if (field === undefined) {
      pluginId = pluginIdOf(value);
    } else if (field === "id") {
      pluginId = stringValue(value);
    }
    if (pluginId) {
      ids.set(normalizeCatalogAlias(alias), pluginId);
    }
  }
  return ids;
}
