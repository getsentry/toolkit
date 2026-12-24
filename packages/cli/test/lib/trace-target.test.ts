/**
 * Tests for shared trace-target parsing and resolution.
 *
 * Tests the trace-target and dual-mode parsers, and the resolvers from
 * src/lib/trace-target.ts. The syntax itself is tested in
 * id-arguments.test.ts.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useEnvSandbox, useTestConfigDir } from "../helpers.js";

vi.mock("../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

vi.mock("../../src/lib/region.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/region.js")>();
  return {
    ...actual,
    resolveEffectiveOrg: vi.fn(actual.resolveEffectiveOrg),
  };
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../src/lib/api-client.js";
import { getAppIdentity, setAppIdentity } from "../../src/lib/app-identity.js";
import {
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../src/lib/errors.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as region from "../../src/lib/region.js";
import {
  type ParsedTraceTarget,
  parseDualModeInput,
  parseTraceArgumentsInput,
  parseTraceTargetInput,
  resolveTraceArguments,
  resolveTraceOrg,
  resolveTraceOrgOptionalProject,
  resolveTraceOrgProject,
} from "../../src/lib/trace-target.js";

const VALID_TRACE_ID = "aaaa1111bbbb2222cccc3333dddd4444";
const defaultIdentity = getAppIdentity();

/** The target {@link parseTraceTargetInput} parses `args` into. */
describe("resolveTraceOrgOptionalProject auto-detect", () => {
  useTestConfigDir("trace-target-auto-");
  useEnvSandbox(["SENTRY_ORG", "SENTRY_PROJECT"]);

  test("needs only the org", async () => {
    process.env["SENTRY_ORG"] = "acme";
    const parsed = parsedTraceTarget(
      [VALID_TRACE_ID],
      "sentry trace view <trace-id>",
    );

    expect(
      await resolveTraceOrgOptionalProject(
        parsed,
        "/tmp",
        "trace view",
        "sentry trace view [<org>/<project>/]<trace-id>",
      ),
    ).toEqual({ traceId: VALID_TRACE_ID, org: "acme" });
  });
});

function parsedTraceTarget(
  args: readonly string[],
  usageHint: string,
): ParsedTraceTarget {
  return parseTraceTargetInput(args, usageHint).parsed;
}

describe("parseTraceTargetInput with one argument", () => {
  const HINT = "sentry span list [<org>/<project>/]<trace-id>";

  test("bare trace ID → auto-detect", () => {
    const result = parsedTraceTarget([VALID_TRACE_ID], HINT);
    expect(result.type).toBe("auto-detect");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("normalizes uppercase trace ID", () => {
    const result = parsedTraceTarget(
      ["AAAA1111BBBB2222CCCC3333DDDD4444"],
      HINT,
    );
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("strips UUID dashes from trace ID", () => {
    const result = parsedTraceTarget(
      ["aaaa1111-bbbb-2222-cccc-3333dddd4444"],
      HINT,
    );
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("org/trace-id → org-scoped", () => {
    const result = parsedTraceTarget([`my-org/${VALID_TRACE_ID}`], HINT);
    expect(result.type).toBe("org-scoped");
    expect(result.traceId).toBe(VALID_TRACE_ID);
    if (result.type === "org-scoped") {
      expect(result.org).toBe("my-org");
    }
  });

  test("org/project/trace-id → explicit", () => {
    const result = parsedTraceTarget(
      [`my-org/my-project/${VALID_TRACE_ID}`],
      HINT,
    );
    expect(result.type).toBe("explicit");
    expect(result.traceId).toBe(VALID_TRACE_ID);
    if (result.type === "explicit") {
      expect(result.org).toBe("my-org");
      expect(result.project).toBe("my-project");
    }
  });

  test("preserves underscores in slugs (see #770)", () => {
    // Sentry accepts underscores in project slugs, so they must flow
    // through the trace-target parser unchanged.
    const result = parsedTraceTarget(
      [`my_org/my_project/${VALID_TRACE_ID}`],
      HINT,
    );
    expect(result.type).toBe("explicit");
    if (result.type === "explicit") {
      expect(result.org).toBe("my_org");
      expect(result.project).toBe("my_project");
      expect(result.normalized).toBeUndefined();
    }
  });

  test("trailing slash without trace ID throws", () => {
    expect(() => parsedTraceTarget(["my-org/"], HINT)).toThrow(ContextError);
  });

  test("invalid trace ID throws ValidationError", () => {
    expect(() => parsedTraceTarget(["not-a-trace-id"], HINT)).toThrow(
      ValidationError,
    );
  });
});

describe("parseTraceTargetInput with a target argument", () => {
  test("explicit target (org/project)", () => {
    const result = parsedTraceTarget(
      ["my-org/my-project", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    expect(result.type).toBe("explicit");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("org-all target (org/) → org-scoped", () => {
    const result = parsedTraceTarget(
      ["my-org/", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    expect(result.type).toBe("org-scoped");
    if (result.type === "org-scoped") {
      expect(result.org).toBe("my-org");
    }
  });

  test("bare slug → project-search", () => {
    const result = parsedTraceTarget(
      ["frontend", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    expect(result.type).toBe("project-search");
    if (result.type === "project-search") {
      expect(result.projectSlug).toBe("frontend");
    }
  });

  test("preserves scoped display-name metadata", () => {
    const result = parsedTraceTarget(
      ["my-org/My Project", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    expect(result).toMatchObject({
      type: "project-search",
      org: "my-org",
      projectSlug: "My Project",
      originalSlug: "My Project",
    });
  });

  test("empty string → auto-detect", () => {
    const result = parsedTraceTarget(
      ["", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    expect(result.type).toBe("auto-detect");
  });
});

describe("trace target resolution", () => {
  let findProjectsBySlugSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    findProjectsBySlugSpy = vi.spyOn(apiClient, "findProjectsBySlug");
  });

  afterEach(() => {
    findProjectsBySlugSpy.mockRestore();
  });

  test("org-only mode uses the parent org of a matching bare project", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "frontend",
          name: "Frontend",
          orgSlug: "project-owner",
        },
      ],
      orgs: [{ slug: "project-owner", name: "Project Owner" }],
    });
    const parsed = parsedTraceTarget(
      ["frontend", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );

    const resolved = await resolveTraceOrg(
      parsed,
      "/tmp",
      "trace logs",
      "sentry trace logs [<org>/[<project>/]]<trace-id>",
    );

    expect(resolved.org).toBe("project-owner");
  });

  test("project-bound errors preserve the full trace usage hint", async () => {
    findProjectsBySlugSpy.mockResolvedValue({ projects: [], orgs: [] });
    const parsed = parsedTraceTarget(
      ["missing", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    const usageHint = "sentry span view [<org>/<project>/]<span-id>";

    try {
      await resolveTraceOrgProject(parsed, "/tmp", "span view", usageHint);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ResolutionError);
      expect((error as ResolutionError).hint).toBe(usageHint);
    }
  });

  test("org-capable errors preserve the full trace usage hint", async () => {
    findProjectsBySlugSpy.mockResolvedValue({ projects: [], orgs: [] });
    const parsed = parsedTraceTarget(
      ["missing", VALID_TRACE_ID],
      "sentry trace view <target> <trace-id>",
    );
    const usageHint = "sentry trace view [<org>/<project>/]<trace-id>";

    try {
      await resolveTraceOrgOptionalProject(
        parsed,
        "/tmp",
        "trace view",
        usageHint,
      );
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ResolutionError);
      expect((error as ResolutionError).hint).toBe(usageHint);
    }
  });

  describe("under another program name", () => {
    beforeEach(() => {
      setAppIdentity({ name: "sentry-mcp", packageName: "@sentry/mcp-server" });
      findProjectsBySlugSpy.mockResolvedValue({
        projects: [
          { id: "1", slug: "frontend", name: "Frontend", orgSlug: "org-a" },
          { id: "2", slug: "frontend", name: "Frontend", orgSlug: "org-b" },
        ],
        orgs: [
          { slug: "org-a", name: "Org A" },
          { slug: "org-b", name: "Org B" },
        ],
      });
    });

    afterEach(() => {
      setAppIdentity(defaultIdentity);
    });

    test.each([
      ["log list", resolveTraceOrg],
      ["span list", resolveTraceOrgProject],
      ["trace view", resolveTraceOrgOptionalProject],
    ])(
      "an ambiguous project names the program once in %s suggestions",
      async (commandName, resolve) => {
        const parsed = parsedTraceTarget(
          ["frontend", VALID_TRACE_ID],
          "sentry trace view <target> <trace-id>",
        );

        const error = await resolve(
          parsed,
          "/tmp",
          commandName,
          `sentry-mcp ${commandName} [<org>/<project>/]<trace-id>`,
        ).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ResolutionError);
        const message = (error as ResolutionError).message;
        expect(message).toContain(`sentry-mcp ${commandName} org-a/frontend`);
        expect(message).not.toContain("sentry-mcp sentry-mcp");
      },
    );
  });
});

describe("parseTraceTargetInput", () => {
  const HINT = "sentry span list [<org>/<project>/]<trace-id>";

  test("empty args throws ContextError", () => {
    expect(() => parsedTraceTarget([], HINT)).toThrow(ContextError);
  });

  test("single arg: bare trace ID → auto-detect", () => {
    const result = parsedTraceTarget([VALID_TRACE_ID], HINT);
    expect(result.type).toBe("auto-detect");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("single arg: org/project/trace-id → explicit", () => {
    const result = parsedTraceTarget(
      [`my-org/my-project/${VALID_TRACE_ID}`],
      HINT,
    );
    expect(result.type).toBe("explicit");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("single arg: org/trace-id → org-scoped", () => {
    const result = parsedTraceTarget([`my-org/${VALID_TRACE_ID}`], HINT);
    expect(result.type).toBe("org-scoped");
  });

  test("two args: target + trace-id", () => {
    const result = parsedTraceTarget(
      ["my-org/my-project", VALID_TRACE_ID],
      HINT,
    );
    expect(result.type).toBe("explicit");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("two args: bare slug + trace-id → project-search", () => {
    const result = parsedTraceTarget(["frontend", VALID_TRACE_ID], HINT);
    expect(result.type).toBe("project-search");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("invalid trace ID throws ValidationError", () => {
    expect(() => parsedTraceTarget(["not-valid"], HINT)).toThrow(
      ValidationError,
    );
  });
});

describe("trailing slashes and Sentry trace URLs (CLI-13F)", () => {
  const HINT = "sentry trace view [<org>/<project>/]<trace-id>";
  let savedUrl: string | undefined;
  let savedHost: string | undefined;

  beforeEach(() => {
    savedUrl = process.env["SENTRY_URL"];
    savedHost = process.env["SENTRY_HOST"];
  });

  afterEach(() => {
    if (savedUrl === undefined) {
      delete process.env["SENTRY_URL"];
    } else {
      process.env["SENTRY_URL"] = savedUrl;
    }
    if (savedHost === undefined) {
      delete process.env["SENTRY_HOST"];
    } else {
      process.env["SENTRY_HOST"] = savedHost;
    }
  });

  test("canonical trace URL with trailing slash → org-scoped", () => {
    const result = parsedTraceTarget(
      [`https://my-org.sentry.io/explore/traces/trace/${VALID_TRACE_ID}/`],
      HINT,
    );
    expect(result).toEqual({
      type: "org-scoped",
      traceId: VALID_TRACE_ID,
      org: "my-org",
    });
  });

  test("trace URL without trailing slash and with query → org-scoped", () => {
    const result = parsedTraceTarget(
      [
        `https://my-org.sentry.io/explore/traces/trace/${VALID_TRACE_ID}?statsPeriod=24h`,
      ],
      HINT,
    );
    expect(result).toEqual({
      type: "org-scoped",
      traceId: VALID_TRACE_ID,
      org: "my-org",
    });
  });

  test("legacy /organizations/ trace URL → org-scoped", () => {
    const result = parsedTraceTarget(
      [`https://sentry.io/organizations/my-org/traces/${VALID_TRACE_ID}/`],
      HINT,
    );
    expect(result.type).toBe("org-scoped");
    expect(result.traceId).toBe(VALID_TRACE_ID);
  });

  test("a Sentry URL without a trace ID is not a trace URL", () => {
    expect(() =>
      parsedTraceTarget(["https://sentry.io/organizations/my-org/"], HINT),
    ).toThrow(ContextError);
  });

  test("org/project/<trace-id>/ → explicit", () => {
    const result = parsedTraceTarget(
      [`my-org/my-project/${VALID_TRACE_ID}/`],
      HINT,
    );
    expect(result).toEqual({
      type: "explicit",
      traceId: VALID_TRACE_ID,
      org: "my-org",
      project: "my-project",
    });
  });

  test("<trace-id>/ → auto-detect", () => {
    const result = parsedTraceTarget([`${VALID_TRACE_ID}/`], HINT);
    expect(result).toEqual({ type: "auto-detect", traceId: VALID_TRACE_ID });
  });

  test("org/project/ still throws ContextError (trace ID omitted)", () => {
    expect(() => parsedTraceTarget(["my-org/my-project/"], HINT)).toThrow(
      ContextError,
    );
  });

  test("parseDualModeInput treats a trace URL as trace mode", () => {
    const result = parseDualModeInput(
      [`https://my-org.sentry.io/explore/traces/trace/${VALID_TRACE_ID}/`],
      HINT,
    );
    expect(result).toMatchObject({
      mode: "trace",
      trace: {
        parsed: { type: "org-scoped", traceId: VALID_TRACE_ID, org: "my-org" },
      },
    });
  });

  test("parseDualModeInput treats org/<trace-id>/ as trace mode", () => {
    const result = parseDualModeInput([`my-org/${VALID_TRACE_ID}/`], HINT);
    expect(result.mode).toBe("trace");
  });
});

describe("parsing without side effects", () => {
  const HINT = "sentry log list [<org>/[<project>/]]<trace-id>";
  const SELF_HOSTED_URL = `https://sentry.example.com/organizations/acme/traces/${VALID_TRACE_ID}/`;
  let savedUrl: string | undefined;

  beforeEach(() => {
    savedUrl = process.env["SENTRY_URL"];
  });

  afterEach(() => {
    if (savedUrl === undefined) {
      delete process.env["SENTRY_URL"];
    } else {
      process.env["SENTRY_URL"] = savedUrl;
    }
  });

  test("a pasted URL's server is returned, not applied", () => {
    // Applying a server with no account throws HostScopeError
    expect(parseTraceTargetInput([SELF_HOSTED_URL], HINT)).toEqual({
      parsed: { type: "org-scoped", traceId: VALID_TRACE_ID, org: "acme" },
      baseUrl: "https://sentry.example.com",
      warnings: [],
    });
    expect(parseDualModeInput([SELF_HOSTED_URL], HINT)).toMatchObject({
      mode: "trace",
      trace: { baseUrl: "https://sentry.example.com" },
    });
    expect(process.env["SENTRY_URL"]).toBe(savedUrl);
  });

  test("ignored extra arguments are returned as a warning", () => {
    expect(
      parseTraceTargetInput(["acme/web", VALID_TRACE_ID, "extra"], HINT),
    ).toEqual({
      parsed: {
        type: "explicit",
        traceId: VALID_TRACE_ID,
        org: "acme",
        project: "web",
      },
      warnings: [`Extra arguments ignored: extra. Expected: ${HINT}`],
    });
  });
});

describe("trace arguments, recovering a malformed trace ID", () => {
  const HINT = "sentry trace view [<org>/[<project>/]]<trace-id>";
  const resolve = (args: readonly string[]) =>
    resolveTraceArguments(parseTraceArgumentsInput(args, HINT));

  beforeEach(() => {
    vi.spyOn(region, "resolveEffectiveOrg").mockImplementation(
      async (org) => org,
    );
  });

  afterEach(() => {
    vi.mocked(region.resolveEffectiveOrg).mockRestore();
  });

  test("parsing keeps the trace ID as typed", () => {
    expect(parseTraceArgumentsInput(["acme/web", "nothex"], HINT)).toEqual({
      parsed: {
        type: "explicit",
        org: "acme",
        project: "web",
        traceId: "nothex",
      },
      targetArg: "acme/web",
      warnings: [],
    });
  });

  test("resolving normalizes a valid trace ID", async () => {
    await expect(resolve([VALID_TRACE_ID.toUpperCase()])).resolves.toEqual({
      type: "auto-detect",
      traceId: VALID_TRACE_ID,
    });
  });

  test("recovers a malformed trace ID after the org", async () => {
    await expect(resolve([`acme/${VALID_TRACE_ID}xyz`])).resolves.toEqual({
      type: "org-scoped",
      traceId: VALID_TRACE_ID,
      org: "acme",
    });
  });

  test("recovers a trace ID with a URL fragment prefix after the org", async () => {
    await expect(resolve([`acme/trace-${VALID_TRACE_ID}`])).resolves.toEqual({
      type: "org-scoped",
      traceId: VALID_TRACE_ID,
      org: "acme",
    });
  });

  test("a partial trace ID after the org reaches recovery", async () => {
    // Without a project there is nothing to look the prefix up in, so
    // recovery finds no match, rather than the trace ID being missing.
    const prefix = VALID_TRACE_ID.slice(0, 12);
    await expect(resolve([`acme/${prefix}`])).rejects.toMatchObject({
      constructor: ResolutionError,
      resource: `Trace '${prefix}'`,
      headline: "not found",
    });
  });

  test("<org>/<project> is still missing the trace ID", () => {
    expect(() => parseTraceArgumentsInput(["acme/web"], HINT)).toThrow(
      ContextError,
    );
  });
});
