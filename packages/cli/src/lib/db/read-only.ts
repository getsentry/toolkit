/**
 * Database handles for invocations with persistence off: they read what the
 * CLI already stored but never write.
 *
 * {@link readOnlyView} wraps the shared connection and passes only `SELECT`
 * statements through. Everything else is dropped, including the
 * `DELETE ... RETURNING` drains that read through `get()`/`all()`.
 *
 * {@link nullDatabase} stands in when there's no `cli.db` to read or it won't
 * open. Reads miss (`get()` returns `null`, `all()` returns `[]`) and writes
 * do nothing. It skips schema setup and migrations, which read rows they
 * expect to exist, so callers must not depend on any table being present.
 *
 * {@link writeFailingDatabase} stands in when there's no SQLite driver: reads
 * miss the same way and cache writes are dropped, but writes to persistent
 * tables (logins, settings) throw, so a command that must save something
 * fails instead of losing it.
 *
 * @module
 */

import { CACHE_TABLES, TABLE_SCHEMAS } from "./schema.js";
import type { DatabaseHandle } from "./sqlite.js";

type Statement = ReturnType<DatabaseHandle["query"]>;

const nullStatement: Statement = {
  get: () => null,
  all: () => [],
  run: () => {
    // Writes are dropped.
  },
};

/** The shared null store. It holds no state, so one instance serves every call. */
export const nullDatabase: DatabaseHandle = {
  exec: () => {
    // Statements are dropped.
  },
  query: () => nullStatement,
  transaction:
    <T>(fn: () => T) =>
    () =>
      fn(),
  close: () => {
    // Nothing to close.
  },
};

const READ_STATEMENT = /^\s*SELECT\b/i;

/**
 * A view of `db` that reads but never writes. `close()` does nothing: the
 * connection is shared with invocations that persist.
 */
export function readOnlyView(db: DatabaseHandle): DatabaseHandle {
  return {
    ...nullDatabase,
    query: (sql) => (READ_STATEMENT.test(sql) ? db.query(sql) : nullStatement),
  };
}

const CACHE_TABLE_NAMES = new Set(CACHE_TABLES);
const TABLE_NAMES = new Set(Object.keys(TABLE_SCHEMAS));

/**
 * Whether `sql` reads, or writes only a cache table, so it can be skipped.
 *
 * SQLite names the table an `INSERT`, `REPLACE`, `UPDATE`, or `DELETE` writes
 * before any subquery, so the first word that is one of the CLI's tables is
 * the target. A statement that names none can't be classified and isn't
 * skipped.
 */
function isSkippable(sql: string): boolean {
  if (READ_STATEMENT.test(sql)) {
    return true;
  }
  const table = sql.split(/[^\w]+/).find((word) => TABLE_NAMES.has(word));
  return table !== undefined && CACHE_TABLE_NAMES.has(table);
}

/**
 * A store that reads nothing, drops writes to cache tables, and throws
 * `error` on every other statement: writes to persistent tables, `exec()`,
 * and SQL it can't classify.
 */
export function writeFailingDatabase(error: Error): DatabaseHandle {
  const fail = (): never => {
    throw error;
  };
  const failingStatement: Statement = { get: fail, all: fail, run: fail };
  return {
    ...nullDatabase,
    exec: fail,
    query: (sql) => (isSkippable(sql) ? nullStatement : failingStatement),
  };
}
