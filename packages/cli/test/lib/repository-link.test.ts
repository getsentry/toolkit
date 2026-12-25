/**
 * Saving projects found from DSNs as links to the checkout's repository.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";

const {
  mockFindSentryRepository,
  mockLink,
  mockInferRepositoryName,
  mockBaseUrl,
} = vi.hoisted(() => ({
  mockFindSentryRepository: vi.fn(),
  mockLink: vi.fn(),
  mockInferRepositoryName: vi.fn(),
  mockBaseUrl: vi.fn(() => "https://sentry.io"),
}));

vi.mock("../../src/lib/api/repositories.js", () => ({
  findSentryRepository: mockFindSentryRepository,
  linkProjectToRepository: mockLink,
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
import { abortBackgroundRequests } from "../../src/lib/background-requests.js";
import { ApiError, RateLimitError } from "../../src/lib/errors.js";
import { saveRepositoryLinks } from "../../src/lib/repository-link.js";
import { useTestConfigDir } from "../helpers.js";

useTestConfigDir("repository-link-");

const WEB = { org: "acme", project: "web", projectId: 10 };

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
  mockInferRepositoryName.mockReset();
  mockInferRepositoryName.mockReturnValue({
    name: "acme/web",
    remote: "origin",
  });
  mockBaseUrl.mockReturnValue("https://sentry.io");
});

describe("saveRepositoryLinks", () => {
  test("links a DSN's project to the repository with the cli source", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLinks("/repo", [WEB]);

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

  test("clears the cached repository lookup after linking", async () => {
    setCachedRepoProjects("acme/web", []);
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLinks("/repo", [WEB]);

    expect(getCachedRepoProjects("acme/web")).toBeUndefined();
  });

  test("looks the repository up once for each organization", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLinks("/repo", [
      WEB,
      { org: "acme", project: "api", projectId: 11 },
      { org: "other", project: "web", projectId: 12 },
    ]);

    expect(mockFindSentryRepository.mock.calls.map(([org]) => org)).toEqual([
      "acme",
      "other",
    ]);
    expect(mockLink).toHaveBeenCalledTimes(3);
  });

  test("leaves an existing link alone", async () => {
    mockFindSentryRepository.mockResolvedValue(
      repoWithProjects([{ id: "10", slug: "web" }]),
    );

    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("checks a pair again only after a week", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));

    await saveRepositoryLinks("/repo", [WEB]);
    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockFindSentryRepository).toHaveBeenCalledTimes(1);
  });

  test("does not ask again after a client error, such as no project:write", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValue(new ApiError("Forbidden", 403));

    await saveRepositoryLinks("/repo", [WEB]);
    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockLink).toHaveBeenCalledTimes(1);
  });

  test("tries again on the next run after a server error", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValueOnce(new ApiError("Server error", 500));

    await saveRepositoryLinks("/repo", [WEB]);
    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockLink).toHaveBeenCalledTimes(2);
  });

  test("tries again on the next run after a rate limit", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockRejectedValueOnce(new RateLimitError("/repo/"));

    await saveRepositoryLinks("/repo", [WEB]);
    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockLink).toHaveBeenCalledTimes(2);
  });

  test("aborts when the command finishes, and tries again on the next run", async () => {
    mockFindSentryRepository.mockResolvedValue(repoWithProjects([]));
    mockLink.mockImplementationOnce(
      (_org: string, _project: string, _repo: string, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    const pending = saveRepositoryLinks("/repo", [WEB]);
    await vi.waitFor(() => expect(mockLink).toHaveBeenCalledTimes(1));
    abortBackgroundRequests();
    await pending;
    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockLink).toHaveBeenCalledTimes(2);
  });

  test("does nothing when Sentry does not know the repository", async () => {
    mockFindSentryRepository.mockResolvedValue({
      foundAnyRepos: false,
      candidates: [],
    });

    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockLink).not.toHaveBeenCalled();
  });

  test("does nothing on a self-hosted server", async () => {
    mockBaseUrl.mockReturnValue("https://sentry.example.com");

    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockFindSentryRepository).not.toHaveBeenCalled();
  });

  test("does nothing outside a git checkout with a remote", async () => {
    mockInferRepositoryName.mockReturnValue(undefined);

    await saveRepositoryLinks("/repo", [WEB]);

    expect(mockFindSentryRepository).not.toHaveBeenCalled();
  });
});
