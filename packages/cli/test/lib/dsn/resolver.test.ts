import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  findProjectByDsn,
  listOrganizations,
  listProjects,
  resolveOrgDisplayName,
} from "../../../src/lib/api-client.js";
import type {
  SentryOrganization,
  SentryProject,
} from "../../../src/types/index.js";
import { createIsolatedDbContext } from "../../model-based/helpers.js";

// Mock api-client module to avoid real API calls
const {
  mockListOrganizations,
  mockListProjects,
  mockFindProjectByDsn,
  mockResolveOrgDisplayName,
} = vi.hoisted(() => ({
  mockListOrganizations: vi.fn<typeof listOrganizations>(() =>
    Promise.resolve([]),
  ),
  mockListProjects: vi.fn<typeof listProjects>(() => Promise.resolve([])),
  mockFindProjectByDsn: vi.fn<typeof findProjectByDsn>(() =>
    Promise.resolve(null),
  ),
  mockResolveOrgDisplayName: vi.fn<typeof resolveOrgDisplayName>((slug, name) =>
    name ? name : slug,
  ),
}));

vi.mock("../../../src/lib/api-client.js", () => ({
  listOrganizations: mockListOrganizations,
  listProjects: mockListProjects,
  findProjectByDsn: mockFindProjectByDsn,
  resolveOrgDisplayName: mockResolveOrgDisplayName,
  ORG_FANOUT_CONCURRENCY: 5,
}));

// Now import the resolver after mocking
import { getCachedDsn, setCachedDsn } from "../../../src/lib/db/dsn-cache.js";
import {
  getAccessibleProjects,
  resolveProject,
} from "../../../src/lib/dsn/resolver.js";
import type { DetectedDsn } from "../../../src/lib/dsn/types.js";

describe("resolveProject", () => {
  let cleanup: () => void;

  beforeEach(() => {
    cleanup = createIsolatedDbContext();
    mockListOrganizations.mockClear();
    mockListProjects.mockClear();
    mockFindProjectByDsn.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  test("returns resolved info if DSN already has resolved field", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@o123.ingest.sentry.io/456",
      protocol: "https",
      publicKey: "abc123",
      host: "o123.ingest.sentry.io",
      projectId: "456",
      orgId: "123",
      source: "env",
      resolved: {
        orgSlug: "my-org",
        orgName: "My Organization",
        projectSlug: "frontend",
        projectName: "Frontend App",
      },
    };

    const result = await resolveProject("/some/path", dsn);

    expect(result.orgSlug).toBe("my-org");
    expect(result.orgName).toBe("My Organization");
    expect(result.projectSlug).toBe("frontend");
    expect(result.projectName).toBe("Frontend App");
    expect(result.dsn).toBe(dsn);
    expect(result.sourceDescription).toContain("SENTRY_DSN");
    // Should not call API
    expect(mockListOrganizations).not.toHaveBeenCalled();
    expect(mockFindProjectByDsn).not.toHaveBeenCalled();
  });

  test("resolves DSN without orgId using findProjectByDsn", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@sentry.io/456",
      protocol: "https",
      publicKey: "abc123",
      host: "sentry.io",
      projectId: "456",
      // No orgId - self-hosted or legacy DSN
      source: "env_file",
      sourcePath: ".env",
    };

    mockFindProjectByDsn.mockResolvedValue({
      id: "456",
      slug: "my-project",
      name: "My Project",
      organization: {
        id: "123",
        slug: "my-org",
        name: "My Organization",
      },
    });

    const result = await resolveProject("/test/path", dsn);

    expect(result.orgSlug).toBe("my-org");
    expect(result.orgName).toBe("My Organization");
    expect(result.projectSlug).toBe("my-project");
    expect(result.projectName).toBe("My Project");
    expect(mockFindProjectByDsn).toHaveBeenCalledWith(
      "https://abc123@sentry.io/456",
      "abc123",
    );
  });

  test("throws when DSN without orgId cannot be resolved", async () => {
    const dsn: DetectedDsn = {
      raw: "https://unknown@sentry.io/999",
      protocol: "https",
      publicKey: "unknown",
      host: "sentry.io",
      projectId: "999",
      source: "code",
      sourcePath: "app.js",
    };

    mockFindProjectByDsn.mockResolvedValue(null);

    await expect(resolveProject("/test/path", dsn)).rejects.toThrow(
      /Cannot resolve project.*DSN could not be matched/,
    );
  });

  test("throws when project has no organization", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@sentry.io/456",
      protocol: "https",
      publicKey: "abc123",
      host: "sentry.io",
      projectId: "456",
      source: "env",
    };

    mockFindProjectByDsn.mockResolvedValue({
      id: "456",
      slug: "orphan-project",
      name: "Orphan Project",
      // No organization
    });

    await expect(resolveProject("/test/path", dsn)).rejects.toThrow(
      /Cannot resolve project/,
    );
  });

  test("resolves DSN with orgId using listOrganizations and listProjects", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@o123.ingest.sentry.io/456",
      protocol: "https",
      publicKey: "abc123",
      host: "o123.ingest.sentry.io",
      projectId: "456",
      orgId: "123",
      source: "code",
      sourcePath: "src/sentry.ts",
    };

    mockListOrganizations.mockResolvedValue([
      { id: "999", slug: "other-org", name: "Other Org" },
      { id: "123", slug: "my-org", name: "My Organization" },
    ]);

    mockListProjects.mockResolvedValue([
      { id: "789", slug: "other-project", name: "Other Project" },
      { id: "456", slug: "frontend", name: "Frontend App" },
    ]);

    const result = await resolveProject("/test/path", dsn);

    expect(result.orgSlug).toBe("my-org");
    expect(result.orgName).toBe("My Organization");
    expect(result.projectSlug).toBe("frontend");
    expect(result.projectName).toBe("Frontend App");
    expect(mockListOrganizations).toHaveBeenCalled();
    expect(mockListProjects).toHaveBeenCalledWith("my-org");
  });

  test("throws when organization not found by orgId", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@o999.ingest.sentry.io/456",
      protocol: "https",
      publicKey: "abc123",
      host: "o999.ingest.sentry.io",
      projectId: "456",
      orgId: "999",
      source: "env",
    };

    mockListOrganizations.mockResolvedValue([
      { id: "123", slug: "my-org", name: "My Org" },
    ]);

    await expect(resolveProject("/test/path", dsn)).rejects.toThrow(
      /Could not find organization with ID 999/,
    );
  });

  test("throws when project not found by projectId", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@o123.ingest.sentry.io/999",
      protocol: "https",
      publicKey: "abc123",
      host: "o123.ingest.sentry.io",
      projectId: "999",
      orgId: "123",
      source: "env",
    };

    mockListOrganizations.mockResolvedValue([
      { id: "123", slug: "my-org", name: "My Org" },
    ]);

    mockListProjects.mockResolvedValue([
      { id: "456", slug: "existing-project", name: "Existing" },
    ]);

    await expect(resolveProject("/test/path", dsn)).rejects.toThrow(
      /Could not find project with ID 999 in organization my-org/,
    );
  });

  test("handles org ID as string vs number comparison", async () => {
    const dsn: DetectedDsn = {
      raw: "https://key@o42.ingest.sentry.io/100",
      protocol: "https",
      publicKey: "key",
      host: "o42.ingest.sentry.io",
      projectId: "100",
      orgId: "42",
      source: "env",
    };

    // API returns id as number, but DSN has it as string. The client
    // passes the parsed JSON through, so build the fixtures the same way.
    const orgs: SentryOrganization[] = JSON.parse(
      '[{ "id": 42, "slug": "number-org", "name": "Number Org" }]',
    );
    const projects: SentryProject[] = JSON.parse(
      '[{ "id": 100, "slug": "number-project", "name": "Number Project" }]',
    );
    mockListOrganizations.mockResolvedValue(orgs);

    mockListProjects.mockResolvedValue(projects);

    const result = await resolveProject("/test/path", dsn);

    expect(result.orgSlug).toBe("number-org");
    expect(result.projectSlug).toBe("number-project");
  });

  test("does not overwrite cached resolution of a different DSN in the same directory", async () => {
    const cwd = "/test/monorepo";
    const cachedDsnRaw = "https://keyA@o10.ingest.sentry.io/100";

    setCachedDsn(cwd, {
      dsn: cachedDsnRaw,
      projectId: "100",
      orgId: "10",
      source: "env_file",
      sourcePath: ".env",
      resolved: {
        orgSlug: "org-a",
        orgName: "Org A",
        projectSlug: "proj-a",
        projectName: "Project A",
      },
    });

    // Resolve a different DSN with orgId (e.g. SENTRY_DSN override or secondary package DSN)
    const otherDsnWithOrg: DetectedDsn = {
      raw: "https://keyB@o20.ingest.sentry.io/200",
      protocol: "https",
      publicKey: "keyB",
      host: "o20.ingest.sentry.io",
      projectId: "200",
      orgId: "20",
      source: "env",
    };

    mockListOrganizations.mockResolvedValue([
      { id: "20", slug: "org-b", name: "Org B" },
    ]);
    mockListProjects.mockResolvedValue([
      { id: "200", slug: "proj-b", name: "Project B" },
    ]);

    const resolvedB = await resolveProject(cwd, otherDsnWithOrg);
    expect(resolvedB.orgSlug).toBe("org-b");
    expect(resolvedB.projectSlug).toBe("proj-b");

    // Resolve another different DSN without orgId
    const otherDsnNoOrg: DetectedDsn = {
      raw: "https://keyC@sentry.example.com/300",
      protocol: "https",
      publicKey: "keyC",
      host: "sentry.example.com",
      projectId: "300",
      source: "env",
    };

    mockFindProjectByDsn.mockResolvedValue({
      id: "300",
      slug: "proj-c",
      name: "Project C",
      organization: {
        id: "30",
        slug: "org-c",
        name: "Org C",
      },
    });

    const resolvedC = await resolveProject(cwd, otherDsnNoOrg);
    expect(resolvedC.orgSlug).toBe("org-c");
    expect(resolvedC.projectSlug).toBe("proj-c");

    // The cached entry for cachedDsnRaw must retain Org A / Project A
    expect(getCachedDsn(cwd)?.resolved).toEqual({
      orgSlug: "org-a",
      orgName: "Org A",
      projectSlug: "proj-a",
      projectName: "Project A",
    });
  });

  test("falls back via resolveOrgDisplayName when org name is empty for orgId DSN", async () => {
    const dsn: DetectedDsn = {
      raw: "https://abc123@o123.ingest.sentry.io/456",
      protocol: "https",
      publicKey: "abc123",
      host: "o123.ingest.sentry.io",
      projectId: "456",
      orgId: "123",
      source: "env",
    };

    mockListOrganizations.mockResolvedValue([
      { id: "123", slug: "my-org", name: "" },
    ]);
    mockListProjects.mockResolvedValue([
      { id: "456", slug: "frontend", name: "Frontend App" },
    ]);

    const result = await resolveProject("/test/path", dsn);
    expect(result.orgName).toBe("my-org");
    expect(mockResolveOrgDisplayName).toHaveBeenCalledWith("my-org", "");
  });
});

describe("getAccessibleProjects", () => {
  beforeEach(() => {
    mockListOrganizations.mockReset();
    mockListProjects.mockReset();
  });

  test("returns empty array when not authenticated", async () => {
    mockListOrganizations.mockRejectedValue(new Error("Not authenticated"));

    const projects = await getAccessibleProjects();

    expect(projects).toEqual([]);
  });

  test("returns projects from all accessible organizations", async () => {
    mockListOrganizations.mockResolvedValue([
      { id: "1", slug: "org-a", name: "Organization A" },
      { id: "2", slug: "org-b", name: "Organization B" },
    ]);

    // First call for org-a
    mockListProjects.mockResolvedValueOnce([
      { id: "10", slug: "frontend", name: "Frontend" },
      { id: "11", slug: "backend", name: "Backend" },
    ]);

    // Second call for org-b
    mockListProjects.mockResolvedValueOnce([
      { id: "20", slug: "api", name: "API Service" },
    ]);

    const projects = await getAccessibleProjects();

    expect(projects).toHaveLength(3);
    expect(projects).toContainEqual({
      org: "org-a",
      project: "frontend",
      orgName: "Organization A",
      projectName: "Frontend",
    });
    expect(projects).toContainEqual({
      org: "org-a",
      project: "backend",
      orgName: "Organization A",
      projectName: "Backend",
    });
    expect(projects).toContainEqual({
      org: "org-b",
      project: "api",
      orgName: "Organization B",
      projectName: "API Service",
    });
  });

  test("skips organizations that fail to list projects", async () => {
    mockListOrganizations.mockResolvedValue([
      { id: "1", slug: "accessible", name: "Accessible Org" },
      { id: "2", slug: "forbidden", name: "Forbidden Org" },
    ]);

    mockListProjects.mockResolvedValueOnce([
      { id: "10", slug: "my-project", name: "My Project" },
    ]);

    mockListProjects.mockRejectedValueOnce(new Error("403 Forbidden"));

    const projects = await getAccessibleProjects();

    expect(projects).toHaveLength(1);
    expect(projects[0]).toEqual({
      org: "accessible",
      project: "my-project",
      orgName: "Accessible Org",
      projectName: "My Project",
    });
  });

  test("returns empty array when no projects exist", async () => {
    mockListOrganizations.mockResolvedValue([
      { id: "1", slug: "empty-org", name: "Empty Organization" },
    ]);

    mockListProjects.mockResolvedValue([]);

    const projects = await getAccessibleProjects();

    expect(projects).toEqual([]);
  });

  test("handles organization with no access to projects", async () => {
    mockListOrganizations.mockResolvedValue([
      { id: "1", slug: "org-1", name: "Org 1" },
    ]);

    mockListProjects.mockRejectedValue(new Error("Access denied"));

    const projects = await getAccessibleProjects();

    expect(projects).toEqual([]);
  });

  test("falls back via resolveOrgDisplayName when an organization has an empty name", async () => {
    mockListOrganizations.mockResolvedValue([
      { id: "1", slug: "nameless-org", name: "" },
    ]);
    mockListProjects.mockResolvedValue([
      { id: "10", slug: "web", name: "Web" },
    ]);

    const projects = await getAccessibleProjects();

    expect(projects).toEqual([
      {
        org: "nameless-org",
        project: "web",
        orgName: "nameless-org",
        projectName: "Web",
      },
    ]);
  });
});
