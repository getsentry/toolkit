/**
 * Tests for the cache of projects linked to a repository.
 */

import { describe, expect, test } from "vitest";
import { getDatabase } from "../../../src/lib/db/index.js";
import {
  clearRepoProjectCache,
  disableRepoProjectCache,
  getCachedRepoProjects,
  REPO_PROJECT_CACHE_TTL_MS,
  setCachedRepoProjects,
} from "../../../src/lib/db/repo-project-cache.js";
import { useTestConfigDir } from "../../helpers.js";

useTestConfigDir("test-repo-project-cache-");

const WEB = {
  orgSlug: "acme",
  orgName: "Acme",
  id: "10",
  slug: "web",
  source: "manual",
  sourceRoots: ["apps/web/"],
};

describe("repo project cache", () => {
  test("returns the stored projects, matching the repository case-insensitively", () => {
    setCachedRepoProjects("Acme/Web", [WEB]);

    expect(getCachedRepoProjects("acme/web")).toEqual([WEB]);
  });

  test("remembers that a repository has no linked project", () => {
    setCachedRepoProjects("acme/unlinked", []);

    expect(getCachedRepoProjects("acme/unlinked")).toEqual([]);
  });

  test("misses when there is no entry", () => {
    expect(getCachedRepoProjects("acme/other")).toBeUndefined();
  });

  test("misses when the entry is older than the TTL", () => {
    setCachedRepoProjects("acme/web", [WEB]);
    getDatabase()
      .query("UPDATE repo_project_cache SET cached_at = ? WHERE repo_name = ?")
      .run(Date.now() - REPO_PROJECT_CACHE_TTL_MS - 1, "acme/web");

    expect(getCachedRepoProjects("acme/web")).toBeUndefined();
  });

  test("misses when the entry is corrupt", () => {
    getDatabase()
      .query(
        "INSERT INTO repo_project_cache (repo_name, projects_json, cached_at) VALUES (?, ?, ?)",
      )
      .run("acme/web", "{not json", Date.now());

    expect(getCachedRepoProjects("acme/web")).toBeUndefined();
  });

  test("misses after clearing", () => {
    setCachedRepoProjects("acme/web", [WEB]);
    clearRepoProjectCache();

    expect(getCachedRepoProjects("acme/web")).toBeUndefined();
  });

  test("skips reading with --fresh", () => {
    setCachedRepoProjects("acme/web", [WEB]);
    disableRepoProjectCache();

    expect(getCachedRepoProjects("acme/web")).toBeUndefined();
  });
});
