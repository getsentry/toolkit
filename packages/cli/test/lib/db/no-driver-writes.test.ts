/**
 * Checks, against SQLite itself, which statements the no-driver store
 * (`writeFailingDatabase`) skips.
 *
 * The store skips reads and writes to cache tables, and throws on everything
 * else. It finds a write's table from the SQL text, so this test runs every
 * SQL statement in `src/` through `EXPLAIN` on a real database with the CLI's
 * schema. The tables SQLite opens for writing are the truth. A statement must
 * be skipped exactly when every table it writes is a cache table.
 *
 * The statements come from the source: every string, template, and `+` chain
 * that starts with a SQL verb. A template's `${NAME}` is resolved when `NAME`
 * is a string constant in the same file, and other substitutions become `1`.
 * A statement that then doesn't compile is built at run time: it must be in
 * {@link DYNAMIC}, which says where its real SQL is checked.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { writeFailingDatabase } from "../../../src/lib/db/read-only.js";
import {
  CACHE_TABLES,
  initSchema,
  TABLE_SCHEMAS,
} from "../../../src/lib/db/schema.js";
import { __setDriverForTests, Database } from "../../../src/lib/db/sqlite.js";
import {
  clearMetadata,
  getMetadata,
  type MetadataTable,
  setMetadata,
  touchCacheEntry,
  upsert,
} from "../../../src/lib/db/utils.js";
import { useTestConfigDir } from "../../helpers.js";

const CLI_DIR = join(import.meta.dirname, "../../..");
const SRC_DIR = join(CLI_DIR, "src");

/** The CLI writes SQL keywords in upper case; this skips prose like "Update". */
const SQL_START = /^\s*(?:SELECT|WITH|INSERT|REPLACE|UPDATE|DELETE)\s/;

/**
 * Statements that don't compile against the current schema, by file and the
 * first 60 characters of their text: whether the store must skip that text,
 * or what checks the SQL they build at run time.
 */
const DYNAMIC: Record<string, { skipped: boolean } | { checkedBy: string }> = {
  "lib/db/utils.ts: INSERT INTO 1 (1) VALUES (1) ON CONFLICT(1) 1": {
    checkedBy: "upsert(), run for every table",
  },
  "lib/db/utils.ts: SELECT key, value FROM 1 WHERE key IN (1)": {
    checkedBy: "the metadata helpers, run for each key-value table",
  },
  "lib/db/utils.ts: DELETE FROM 1 WHERE key IN (1)": {
    checkedBy: "the metadata helpers, run for each key-value table",
  },
  "lib/db/utils.ts: UPDATE 1 SET last_accessed = ? WHERE 1 = ?": {
    checkedBy: "touchCacheEntry(), run for every cache table",
  },
  // Restoring a backup, which needs a driver: persistent writes throw.
  "lib/db/backup.ts: INSERT INTO accounts (1) VALUES (1)": { skipped: false },
  "lib/db/backup.ts: DELETE FROM auth": { skipped: false },
  // Reads: of tables only older schemas have, or with a computed clause.
  "lib/db/completion-cache.ts: SELECT org_slug, MAX(used) AS used FROM ( SELECT org_slug, l":
    { skipped: true },
  "lib/db/schema.ts: SELECT organization, project FROM defaults WHERE id = 1": {
    skipped: true,
  },
  "lib/db/schema.ts: SELECT token, refresh_token, expires_at, issued_at, updated_":
    { skipped: true },
  "lib/db/schema.ts: SELECT user_id, email, username, 1 FROM user_info WHERE id =":
    { skipped: true },
};

type Statement = { location: string; sql: string };

/** Every `.ts` file under `dir`, skipping generated code. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.includes(join("src", "generated")));
}

/** The string constants declared at the top level of `file`. */
function stringConstants(file: ts.SourceFile): Map<string, string> {
  const constants = new Map<string, string>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.initializer &&
        ts.isStringLiteralLike(declaration.initializer)
      ) {
        constants.set(declaration.name.text, declaration.initializer.text);
      }
    }
  }
  return constants;
}

/** Find every SQL statement in the source. */
function collectStatements(): Statement[] {
  const statements: Statement[] = [];
  for (const path of sourceFiles(SRC_DIR)) {
    const text = readFileSync(path, "utf8");
    if (!/SELECT|INSERT|UPDATE|DELETE|REPLACE/.test(text)) {
      continue;
    }
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const constants = stringConstants(file);

    const evaluate = (node: ts.Node): string | undefined => {
      if (ts.isStringLiteralLike(node)) {
        return node.text;
      }
      if (ts.isTemplateExpression(node)) {
        return (
          node.head.text +
          node.templateSpans
            .map((span) => {
              const value = ts.isIdentifier(span.expression)
                ? constants.get(span.expression.text)
                : undefined;
              return (value ?? "1") + span.literal.text;
            })
            .join("")
        );
      }
      if (ts.isParenthesizedExpression(node)) {
        return evaluate(node.expression);
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ) {
        const left = evaluate(node.left);
        const right = evaluate(node.right);
        return left !== undefined && right !== undefined
          ? left + right
          : undefined;
      }
      return;
    };

    const visit = (node: ts.Node): void => {
      const sql = evaluate(node);
      if (sql !== undefined) {
        // The outermost expression is the whole statement; skip its parts.
        if (SQL_START.test(sql)) {
          const line =
            file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          statements.push({
            location: `${relative(SRC_DIR, path)}:${line}`,
            sql: sql.replace(/\s+/g, " ").trim(),
          });
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return statements;
}

/**
 * A database with the CLI's schema, opened at collection time because the
 * test list depends on which statements compile.
 */
__setDriverForTests("node");
const db = new Database(":memory:");
__setDriverForTests(null);
initSchema(db);

/** Table names by B-tree root page, to read `EXPLAIN` output. */
const tablesByRootPage = new Map(
  db
    .query("SELECT name, rootpage FROM sqlite_schema WHERE type = 'table'")
    .all()
    .map((row) => [Number(row["rootpage"]), String(row["name"])]),
);

afterAll(() => {
  db.close();
});

/**
 * The tables SQLite writes for `sql`: the ones it opens for writing, or
 * clears for a `DELETE` with no `WHERE`. Throws when `sql` doesn't compile.
 */
function writtenTables(sql: string): Set<string> {
  const tables = new Set<string>();
  for (const row of db.query(`EXPLAIN ${sql}`).all()) {
    const rootPage =
      row["opcode"] === "OpenWrite"
        ? row["p2"]
        : row["opcode"] === "Clear"
          ? row["p1"]
          : undefined;
    const table = tablesByRootPage.get(Number(rootPage));
    if (table !== undefined) {
      tables.add(table);
    }
  }
  return tables;
}

const MISSING_DRIVER = new Error("no driver");
const store = writeFailingDatabase(MISSING_DRIVER);

/** Whether the no-driver store skips `sql` instead of throwing. */
function isSkipped(sql: string): boolean {
  try {
    store.query(sql).run();
    return true;
  } catch (error) {
    if (error === MISSING_DRIVER) {
      return false;
    }
    throw error;
  }
}

/** Whether every table in `tables` is a cache table (a read writes none). */
function onlyCaches(tables: Set<string>): boolean {
  return [...tables].every((table) => CACHE_TABLES.includes(table));
}

describe("the no-driver store matches SQLite on", () => {
  const statements = collectStatements();
  const dynamic: (Statement & { key: string })[] = [];
  const checked: Statement[] = [];
  for (const statement of statements) {
    try {
      writtenTables(statement.sql);
      checked.push(statement);
    } catch {
      const file = statement.location.split(":")[0];
      dynamic.push({
        ...statement,
        key: `${file}: ${statement.sql.slice(0, 60)}`,
      });
    }
  }

  test("enough statements to be meaningful", () => {
    expect(checked.length).toBeGreaterThan(100);
  });

  test("every statement that doesn't compile is in DYNAMIC", () => {
    const keys = [...new Set(dynamic.map(({ key }) => key))];
    expect(keys.sort()).toEqual(Object.keys(DYNAMIC).sort());
  });

  test.each(dynamic)("$location (built at run time): $sql", ({ key, sql }) => {
    const expected = DYNAMIC[key];
    if (expected && "skipped" in expected) {
      expect(isSkipped(sql)).toBe(expected.skipped);
    }
  });

  test.each(checked)("$location: $sql", ({ sql }) => {
    expect(isSkipped(sql)).toBe(onlyCaches(writtenTables(sql)));
  });

  test.each(Object.keys(TABLE_SCHEMAS))("upsert() into %s", (table) => {
    const schema = TABLE_SCHEMAS[table];
    if (!schema) {
      throw new Error(`No schema for ${table}`);
    }
    const columns = Object.keys(schema.columns);
    const conflict = schema.compositePrimaryKey ?? [
      columns.find((column) => schema.columns[column]?.primaryKey) ??
        columns[0],
    ];
    const data = Object.fromEntries(columns.map((column) => [column, 1]));
    const { sql } = upsert(table, data, conflict as string[]);

    expect(writtenTables(sql)).toEqual(new Set([table]));
    expect(isSkipped(sql)).toBe(CACHE_TABLES.includes(table));
  });
});

describe("the metadata helpers", () => {
  type QueryRunner = Parameters<typeof getMetadata>[0];

  /** The SQL a helper sends, from a runner that only records it. */
  function sqlOf(helper: (db: QueryRunner) => void): string[] {
    const sent: string[] = [];
    const runner = {
      query: (sql: string) => {
        sent.push(sql);
        return { all: () => [], get: () => null, run: () => ({}) };
      },
      transaction: (fn: () => void) => fn,
    } as unknown as QueryRunner;
    helper(runner);
    return sent;
  }

  const tables: MetadataTable[] = ["metadata", "cache_metadata"];

  test.each(tables)("on %s", (table) => {
    const reads = sqlOf((db) => getMetadata(db, ["a", "b"], table));
    const writes = [
      ...sqlOf((db) => setMetadata(db, { a: "1" }, table)),
      ...sqlOf((db) => clearMetadata(db, ["a", "b"], table)),
    ];

    for (const sql of reads) {
      expect(writtenTables(sql)).toEqual(new Set());
      expect(isSkipped(sql)).toBe(true);
    }
    expect(writes).toHaveLength(2);
    for (const sql of writes) {
      expect(writtenTables(sql)).toEqual(new Set([table]));
      expect(isSkipped(sql)).toBe(CACHE_TABLES.includes(table));
    }
  });
});

describe("touchCacheEntry()", () => {
  useTestConfigDir("no-driver-writes-");

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const touched = CACHE_TABLES.filter(
    (table) => TABLE_SCHEMAS[table]?.columns["last_accessed"],
  );

  test.each(touched)("on %s is skipped", (table) => {
    const schema = TABLE_SCHEMAS[table];
    const keyColumn =
      Object.keys(schema?.columns ?? {}).find(
        (column) => schema?.columns[column]?.primaryKey,
      ) ?? "rowid";
    const query = vi.spyOn(Database.prototype, "query");

    touchCacheEntry(table, keyColumn, "key");

    const sql = query.mock.calls.map(([statement]) => statement).at(-1);
    expect(sql).toBeDefined();
    expect(writtenTables(sql as string)).toEqual(new Set([table]));
    expect(isSkipped(sql as string)).toBe(true);
  });
});
