/**
 * Reads a Gradle version catalog (`gradle/libs.versions.toml`): its
 * `[plugins]` table, so the Android wizard can recognize a module that applies
 * a plugin by alias, as `alias(libs.plugins.android.application)`, and its
 * `[libraries]` table with the `[versions]` they refer to, so it can tell
 * which Sentry SDK version an app declares.
 *
 * A line-based read of those tables, not a TOML parser. It understands the
 * plugin and library notations Gradle documents:
 *
 * ```toml
 * [plugins]
 * android-application = { id = "com.android.application", version.ref = "agp" }
 * kotlin-android = "org.jetbrains.kotlin.android:2.0.0"
 * android-library.id = "com.android.library"
 *
 * [plugins.compose]
 * id = "org.jetbrains.kotlin.plugin.compose"
 *
 * [libraries]
 * sentry-android = { module = "io.sentry:sentry-android", version.ref = "sentry" }
 * sentry-bom = "io.sentry:sentry-bom:8.60.0"
 * timber = { group = "com.jakewharton.timber", name = "timber", version = "5.0.1" }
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

/**
 * Captures each `key = "string"` field of an inline table, with dotted keys,
 * as `version.ref` in `{ module = "a:b", version.ref = "c" }`.
 */
const INLINE_STRING_FIELD_RE =
  /[{,]\s*((?:(?:"[^"]*"|'[^']*'|[\w-]+)\s*\.\s*)*(?:"[^"]*"|'[^']*'|[\w-]+))\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Matches a `version` field whose value is a rich version table, as `version = { strictly = "1.0" }`. */
const INLINE_RICH_VERSION_RE =
  /[{,]\s*(?:version|"version"|'version')\s*=\s*\{/;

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

/** One `key = value` line of a catalog, with the full key path from its table. */
type CatalogEntry = {
  /** The table and key parts, as `plugins`, `android-application`, `id`. */
  path: string[];
  /** The value as written, trimmed. */
  value: string;
};

/** The `key = value` lines of a catalog, skipping comments and arrays of tables. */
function* catalogEntries(toml: string): Generator<CatalogEntry> {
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
      // An array of tables: catalogs keep nothing the wizard reads in one.
      table = [];
      continue;
    }
    const keyValue = KEY_VALUE_RE.exec(line);
    if (!keyValue?.[1] || keyValue[2] === undefined) {
      continue;
    }
    yield {
      path: [...table, ...parseKey(keyValue[1])],
      value: keyValue[2].trim(),
    };
  }
}

/**
 * The plugin id of each alias in the `[plugins]` table of a version catalog,
 * keyed by the normalized alias ({@link normalizeCatalogAlias}).
 */
export function readCatalogPluginIds(toml: string): Map<string, string> {
  const ids = new Map<string, string>();
  for (const {
    path: [section, alias, field, ...rest],
    value,
  } of catalogEntries(toml)) {
    if (section !== "plugins" || !alias || rest.length > 0) {
      continue;
    }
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

/** A `[libraries]` entry of a version catalog. */
export type CatalogLibrary = {
  /** The `group:name` coordinates. */
  module: string;
  /**
   * The version, as written or resolved from `version.ref`. `undefined` when
   * the entry has none, as when a BOM sets it. `null` when it isn't a plain
   * string: a rich version (`strictly`, `require`, `prefer`), or a
   * `version.ref` to a missing or rich `[versions]` entry.
   */
  version: string | null | undefined;
};

/** The fields of a `[libraries]` entry, as read so far. */
type LibraryFields = {
  module?: string;
  group?: string;
  name?: string;
  version?: string;
  versionRef?: string;
  richVersion?: boolean;
};

/**
 * Records one field of a library: `field` is its key path below the alias,
 * as `version`, `ref`, and `text` its string value, or `undefined` when the
 * value isn't a string.
 */
function setLibraryField(
  library: LibraryFields,
  field: string[],
  text: string | undefined,
): void {
  const [name, subfield, ...rest] = field;
  if (rest.length > 0) {
    return;
  }
  if (name === "version") {
    if (subfield === "ref" && text !== undefined) {
      library.versionRef = text;
    } else if (subfield === undefined && text !== undefined) {
      library.version = text;
    } else {
      library.richVersion = true;
    }
  } else if (subfield === undefined && text !== undefined) {
    if (name === "module" || name === "group" || name === "name") {
      library[name] = text;
    }
  }
}

/** Records the value of a library alias: a `group:name[:version]` string or an inline table. */
function setLibraryValue(library: LibraryFields, value: string): void {
  if (!value.startsWith("{")) {
    const [group, name, version] = stringValue(value)?.split(":") ?? [];
    if (group && name) {
      library.module = `${group}:${name}`;
      if (version !== undefined) {
        library.version = version;
      }
    }
    return;
  }
  for (const [, key = "", double, single] of value.matchAll(
    INLINE_STRING_FIELD_RE,
  )) {
    setLibraryField(library, parseKey(key), double ?? single);
  }
  if (INLINE_RICH_VERSION_RE.test(value)) {
    library.richVersion = true;
  }
}

/**
 * The libraries in the `[libraries]` table of a version catalog, with their
 * versions resolved against `[versions]`. Entries without `module`, or
 * `group` and `name`, are left out.
 */
export function readCatalogLibraries(toml: string): CatalogLibrary[] {
  const versions = new Map<string, string>();
  const libraries = new Map<string, LibraryFields>();
  for (const {
    path: [section, key, ...field],
    value,
  } of catalogEntries(toml)) {
    if (!key) {
      continue;
    }
    if (section === "versions" && field.length === 0) {
      const version = stringValue(value);
      if (version !== undefined) {
        versions.set(key, version);
      }
    } else if (section === "libraries") {
      const library = libraries.get(key) ?? {};
      libraries.set(key, library);
      if (field.length === 0) {
        setLibraryValue(library, value);
      } else {
        setLibraryField(library, field, stringValue(value));
      }
    }
  }
  return [...libraries.values()].flatMap((library) => {
    const module =
      library.module ??
      (library.group && library.name
        ? `${library.group}:${library.name}`
        : undefined);
    if (!module) {
      return [];
    }
    let version: string | null | undefined = library.version;
    if (library.richVersion) {
      version = null;
    } else if (library.versionRef !== undefined) {
      version = versions.get(library.versionRef) ?? null;
    }
    return [{ module, version }];
  });
}
