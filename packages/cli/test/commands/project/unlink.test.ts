/**
 * Project Unlink Command Tests
 */

import { beforeEach, describe, expect, test, vi } from "vitest";

const { mockListLinks, mockFindRepository, mockUnlink, mockResolve } =
  vi.hoisted(() => ({
    mockListLinks: vi.fn(),
    mockFindRepository: vi.fn(),
    mockUnlink: vi.fn(),
    mockResolve: vi.fn(),
  }));

vi.mock("../../../src/lib/api/repositories.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/lib/api/repositories.js")
  >()),
  findSentryRepository: mockFindRepository,
  listRepositoryLinks: mockListLinks,
  unlinkProjectFromRepository: mockUnlink,
}));
vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/lib/resolve-target.js")
  >()),
  resolveProjectBoundTarget: mockResolve,
}));

import { unlinkCommand } from "../../../src/commands/project/unlink.js";
import { getDatabase } from "../../../src/lib/db/index.js";
import {
  getCachedRepoProjects,
  setCachedRepoProjects,
} from "../../../src/lib/db/repo-project-cache.js";
import { getMetadata } from "../../../src/lib/db/utils.js";
import { ApiError } from "../../../src/lib/errors.js";
import type { Writer } from "../../../src/types/index.js";
import { loadCommand, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("project-unlink-");

const FLAGS = { yes: true, force: false, "dry-run": false, json: true };
const LINK = { projectId: "10", repositoryId: "77", repoName: "acme/web-app" };
const GITLAB_LINK = {
  projectId: "10",
  repositoryId: "78",
  repoName: "Acme Inc / Web App",
};

async function unlink(repository: string, flags = FLAGS) {
  const write = vi.fn<Writer["write"]>(() => true);
  const func = await loadCommand(unlinkCommand);
  await func.call(
    {
      stdout: { write },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "project", "unlink"],
    },
    flags,
    "acme/web",
    repository,
  );
  return write.mock.calls.map(([chunk]) => chunk).join("");
}

/** Whether the CLI remembers not to link the pair again. */
function isRemembered(link: typeof LINK): boolean {
  const key = `repo_unlinked.${link.projectId}.${link.repositoryId}`;
  return getMetadata(getDatabase(), [key]).has(key);
}

describe("project unlink", () => {
  beforeEach(() => {
    mockResolve.mockReset().mockResolvedValue({ org: "acme", project: "web" });
    mockListLinks.mockReset().mockResolvedValue([LINK, GITLAB_LINK]);
    mockFindRepository.mockReset().mockResolvedValue({});
    mockUnlink.mockReset().mockResolvedValue(undefined);
  });

  test("removes the link and remembers it", async () => {
    setCachedRepoProjects("acme/web-app", []);

    expect(JSON.parse(await unlink("Acme/Web-App"))).toEqual({
      org: "acme",
      project: "web",
      repository: "acme/web-app",
    });

    expect(mockUnlink.mock.calls).toEqual([["acme", "web", "77"]]);
    expect(isRemembered(LINK)).toBe(true);
    expect(getCachedRepoProjects("acme/web-app")).toBeUndefined();
  });

  test("finds a repository by the path of its URL", async () => {
    mockFindRepository.mockResolvedValue({ match: { id: "78" } });

    await unlink("acme-inc/web-app");

    expect(mockUnlink.mock.calls).toEqual([["acme", "web", "78"]]);
  });

  test("names the linked repositories when the given one is not linked", async () => {
    mockFindRepository.mockResolvedValue({ match: { id: "99" } });

    await expect(unlink("acme/other")).rejects.toThrow(
      "Linked repositories: acme/web-app, Acme Inc / Web App",
    );
    expect(mockUnlink).not.toHaveBeenCalled();
  });

  test("--dry-run changes nothing", async () => {
    const output = await unlink("acme/web-app", { ...FLAGS, "dry-run": true });

    expect(JSON.parse(output)).toMatchObject({ dryRun: true });
    expect(mockUnlink).not.toHaveBeenCalled();
    expect(isRemembered(LINK)).toBe(false);
  });

  test("does not remember a link that Sentry refused to remove", async () => {
    mockUnlink.mockRejectedValue(new ApiError("Conflict", 409));

    await expect(unlink("acme/web-app")).rejects.toThrow(ApiError);
    expect(isRemembered(LINK)).toBe(false);
  });

  test("refuses non-interactive runs without --yes", async () => {
    await expect(
      unlink("acme/web-app", { ...FLAGS, yes: false }),
    ).rejects.toThrow("non-interactive mode");
    expect(mockUnlink).not.toHaveBeenCalled();
  });
});
