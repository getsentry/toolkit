/**
 * Saving projects found from DSNs as links to the checkout's repository.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";

const {
  mockFindSentryRepository,
  mockLink,
  mockHasTrustedLink,
  mockGetProject,
  mockInferRepositoryName,
  mockBaseUrl,
  mockDetectAllDsns,
} = vi.hoisted(() => ({
  mockFindSentryRepository: vi.fn(),
  mockLink: vi.fn(),
  mockHasTrustedLink: vi.fn(),
  mockGetProject: vi.fn(),
  mockInferRepositoryName: vi.fn(),
  mockBaseUrl: vi.fn(() => "https://sentry.io"),
  mockDetectAllDsns: vi.fn(),
}));

vi.mock("../../src/lib/api/repositories.js", () => ({
  findSentryRepository: mockFindSentryRepository,
  hasTrustedRepositoryLink: mockHasTrustedLink,
  linkProjectToRepository: mockLink,
}));
vi.mock("../../src/lib/api/projects.js", () => ({
  getProject: mockGetProject,
}));
vi.mock("../../src/lib/dsn/index.js", () => ({
  detectAllDsns: mockDetectAllDsns,
}));
vi.mock("../../src/lib/git.js", () => ({
  inferRepositoryName: mockInferRepositoryName,
}));
vi.mock("../../src/lib/sentry-client.js", () => ({
  getApiBaseUrl: mockBaseUrl,
}));

import {
  getCachedRepoProjects,
  setCachedRepoProjects,
} from "../../src/lib/db/repo-project-cache.js";
import { setOnOffPreference } from "../../src/lib/db/defaults.js";
import { endBackgroundRequests } from "../../src/lib/background-requests.js";
import { ApiError, RateLimitError } from "../../src/lib/errors.js";
import { markDryRun, withInvocation } from "../../src/lib/env.js";
import {
  rememberUnlink,
  saveRepositoryLink,
} from "../../src/lib/repository-link.js";
import { useTestConfigDir } from "../helpers.js";

useTestConfigDir("repository-link-");

const WEB = {
  org: "acme",
  project: "web",
  projectId: 10,
} as const;
/** A DSN whose project is not cached: only its ID is known. */
const WEB_BY_ID = { ...WEB, project: "10" } as const;

function repoWithProjects(projects: { id: string; slug: string }[]) {
  return {
    match: { id: "77", name: "acme/web", projects },
    foundAnyRepos: true,
    candidates: [],
  };
}

beforeEach(() => {
  mockFindSentryRepository.mockReset();
  mockLink.mockReset();
  mockLink.mockResolvedValue(undefined);
  mockGetProject.mockReset();
  mockHasTrustedLink.mockReset();
  mockHasTrustedLink.mockResolvedValue(false);
  mockInferRepositoryName.mockReset();
  mockInferRepositoryName.mockReturnValue({
    name: "acme/web",
    remote: "origin",
  });
  mockBaseUrl.mockReturnValue("https://sentry.io");
  mockDetectAllDsns.mockResolvedValue({
    all: [
      { projectId: "10", source: "code" },
      { projectId: "10", source: "env_file" },
    ],
  });
});

/** What linking `target` prints on stderr. */
async function printedBy(target: typeof WEB | typeof WEB_BY_ID) {
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await saveRepositoryLink("/repo", target);
    return write.mock.calls.map(([chunk]) => String(chunk)).join("");
  } finally {
    write.mockRestore();
  }
}

describe("saveRepositoryLink", () => {
  test("links a DSN's project to the repository with the cli source", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLink("/repo", WEB);

    expect(mockFindSentryRepository).toHaveBeenCalledWith(
      "acme",
      "acme/web",
      ["projects"],
      expect.any(AbortSignal),
    );
    expect(mockLink).toHaveBeenCalledWith(
      "acme",
      "web",
      "77",
      expect.any(AbortSignal),
    );
  });

  test("says which project it linked, by slug when the DSN gave only its ID", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockGetProject.mockResolvedValue({ id: "10", slug: "web" });

    expect(await printedBy(WEB_BY_ID)).toContain(
      "Linked project 'acme/web' to repository 'acme/web' in Sentry",
    );
  });

  test("says nothing when the link is not saved", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValue(new ApiError("Forbidden", 403));

    expect(await printedBy(WEB)).not.toContain("Linked");
  });

  test("says how to undo the link", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    expect(await printedBy(WEB)).toContain(
      "project unlink acme/web acme/web --yes",
    );
  });

  test("does not link a pair again that was unlinked here", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    rememberUnlink("10", "77");

    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("still links a project after another repository was unlinked from it", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    rememberUnlink("10", "78");

    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).toHaveBeenCalledTimes(1);
  });

  test("does nothing with the auto-link preference off", async () => {
    setOnOffPreference("auto-link", false);

    await saveRepositoryLink("/repo", WEB);

    expect(mockFindSentryRepository).not.toHaveBeenCalled();
  });

  test("does nothing with --dry-run", async () => {
    await withInvocation(process.env, async () => {
      markDryRun();
      await saveRepositoryLink("/repo", WEB);
    });

    expect(mockFindSentryRepository).not.toHaveBeenCalled();
  });

  test("clears the cached repository lookup after linking", async () => {
    setCachedRepoProjects("acme/web", []);
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLink("/repo", WEB);

    expect(getCachedRepoProjects("acme/web")).toBeUndefined();
  });

  test("leaves an existing link alone", async () => {
    mockFindSentryRepository.mockResolvedValue(
      repoWithProjects([{ id: "10", slug: "web" }]),
    );

    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("leaves a project alone that is linked to another repository", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockHasTrustedLink.mockResolvedValue(true);

    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test.each([
    {
      name: "the DSNs name several projects",
      all: [
        { projectId: "10", source: "code" },
        { projectId: "42", source: "code" },
      ],
    },
    {
      name: "the DSN comes from the environment",
      all: [{ projectId: "10", source: "env" }],
    },
    {
      name: "the code names another project than the environment",
      all: [
        { projectId: "42", source: "code" },
        { projectId: "10", source: "env" },
      ],
    },
  ])("does not link when $name", async ({ all }) => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockDetectAllDsns.mockResolvedValue({ all });

    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("checks a pair again only after a week", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLink("/repo", WEB);
    await saveRepositoryLink("/repo", WEB);

    expect(mockFindSentryRepository).toHaveBeenCalledTimes(1);
  });

  test("does not ask again after a client error, such as no project:write", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValue(new ApiError("Forbidden", 403));

    await saveRepositoryLink("/repo", WEB);
    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).toHaveBeenCalledTimes(1);
  });

  test("tries again on the next run after a server error", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValueOnce(new ApiError("Server error", 500));

    await saveRepositoryLink("/repo", WEB);
    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).toHaveBeenCalledTimes(2);
  });

  test("tries again on the next run after a rate limit", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValueOnce(new RateLimitError("/repo/"));

    await saveRepositoryLink("/repo", WEB);
    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).toHaveBeenCalledTimes(2);
  });

  test("aborts a lookup when the command finishes, and tries again on the next run", async () => {
    mockFindSentryRepository.mockImplementationOnce(
      (_org: string, _repo: string, _expand: string[], signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    const pending = saveRepositoryLink("/repo", WEB);
    await endBackgroundRequests();
    await pending;
    expect(mockLink).not.toHaveBeenCalled();

    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).toHaveBeenCalledTimes(1);
  });

  test("starts no link once the command has finished", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    const project = Promise.withResolvers<{ id: string; slug: string }>();
    mockGetProject.mockReturnValue(project.promise);

    const pending = saveRepositoryLink("/repo", WEB_BY_ID);
    await vi.waitFor(() => expect(mockGetProject).toHaveBeenCalled());
    await endBackgroundRequests();
    project.resolve({ id: "10", slug: "web" });
    await pending;

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("a link being saved when the command finishes is still reported", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    const saved = Promise.withResolvers<void>();
    mockLink.mockReturnValue(saved.promise);
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    try {
      void saveRepositoryLink("/repo", WEB);
      await vi.waitFor(() => expect(mockLink).toHaveBeenCalledTimes(1));
      const ended = endBackgroundRequests();
      saved.resolve();
      await ended;

      expect(write.mock.calls.join("")).toContain("Linked project 'acme/web'");
    } finally {
      write.mockRestore();
    }
  });

  test("does nothing when Sentry does not know the repository", async () => {
    mockFindSentryRepository.mockResolvedValue({
      foundAnyRepos: false,
      candidates: [],
    });

    await saveRepositoryLink("/repo", WEB);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("does nothing on a self-hosted server", async () => {
    mockBaseUrl.mockReturnValue("https://sentry.example.com");

    await saveRepositoryLink("/repo", WEB);

    expect(mockFindSentryRepository).not.toHaveBeenCalled();
  });

  test("does nothing outside a git checkout with a remote", async () => {
    mockInferRepositoryName.mockReturnValue(undefined);

    await saveRepositoryLink("/repo", WEB);

    expect(mockFindSentryRepository).not.toHaveBeenCalled();
  });
});
