import { describe, expect, test } from "vitest";
import { closeDatabase, getDatabase } from "../../../src/lib/db/index.js";
import {
  CACHE_TABLES,
  CURRENT_SCHEMA_VERSION,
} from "../../../src/lib/db/schema.js";
import { getMetadata, setMetadata } from "../../../src/lib/db/utils.js";
import { useTestConfigDir } from "../../helpers.js";

useTestConfigDir("schema-v23-focused-");

describe("schema v23 cache_metadata", () => {
  test("is a cache table", () => {
    expect(CACHE_TABLES).toContain("cache_metadata");
  });

  test("moves cached values out of metadata and keeps settings", () => {
    const db = getDatabase();
    db.exec("DROP TABLE cache_metadata");
    setMetadata(db, {
      "version_check.last_checked": "1700000000000",
      "version_check.latest_version": "1.2.3",
      "repos_configured.my-org": "false",
      "repos_configured.my-org.checked_at": "1700000000000",
      "defaults.org": "my-org",
      release_channel: "nightly",
    });
    db.query("UPDATE schema_version SET version = 22").run();
    closeDatabase();

    const migrated = getDatabase();
    const cachedKeys = [
      "version_check.last_checked",
      "version_check.latest_version",
      "repos_configured.my-org",
      "repos_configured.my-org.checked_at",
    ];
    expect(
      Object.fromEntries(getMetadata(migrated, cachedKeys, "cache_metadata")),
    ).toEqual({
      "version_check.last_checked": "1700000000000",
      "version_check.latest_version": "1.2.3",
      "repos_configured.my-org": "false",
      "repos_configured.my-org.checked_at": "1700000000000",
    });
    expect(
      Object.fromEntries(
        getMetadata(migrated, [
          ...cachedKeys,
          "defaults.org",
          "release_channel",
        ]),
      ),
    ).toEqual({ "defaults.org": "my-org", release_channel: "nightly" });
    expect(migrated.query("SELECT version FROM schema_version").get()).toEqual({
      version: CURRENT_SCHEMA_VERSION,
    });
  });
});
