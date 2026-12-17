import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCommand } from "../../../../src/commands/alert/metrics/create.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../../src/lib/api-client.js";
import { DEFAULT_SENTRY_URL } from "../../../../src/lib/constants.js";
import { setOrgRegion } from "../../../../src/lib/db/regions.js";
import { ValidationError } from "../../../../src/lib/errors.js";
import { useTestConfigDir } from "../../../helpers.js";
import type { Writer } from "../../../../src/types/index.js";

const getConfigDir = useTestConfigDir("test-alert-metrics-create-", {
  isolateProjectRoot: true,
});

type CreateFlags = {
  readonly aggregate: string;
  readonly dataset: string;
  readonly "time-window": number;
  readonly environment?: string;
  readonly owner?: string;
  readonly name?: string;
  readonly query?: string;
  readonly trigger?: string[];
  readonly project?: string[];
  readonly "dry-run": boolean;
  readonly json: boolean;
};

const TRIGGER = '{"alertThreshold":100}';

/** The flag values Stricli fills in from the defaults */
const DEFAULT_FLAGS: CreateFlags = {
  aggregate: "count()",
  dataset: "spans",
  "time-window": 60,
  "dry-run": true,
  json: true,
};

function createContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    stdout: { write: stdoutWrite },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: getConfigDir(),
    commandPrefix: ["sentry", "alert", "metrics", "create"],
    stdoutWrite,
  };
}

type CreateFunc = (
  this: unknown,
  flags: CreateFlags,
  ...args: string[]
) => Promise<void>;

async function run(
  context: ReturnType<typeof createContext>,
  flags: Partial<CreateFlags>,
  ...args: string[]
): Promise<void> {
  const func = (await createCommand.loader()) as unknown as CreateFunc;
  await func.call(context, { ...DEFAULT_FLAGS, ...flags }, ...args);
}

function jsonOutput(context: ReturnType<typeof createContext>): unknown {
  return JSON.parse(
    context.stdoutWrite.mock.calls.map((call) => call[0]).join(""),
  );
}

describe("alert metrics create", () => {
  let findProjectsBySlugSpy: ReturnType<typeof vi.spyOn>;
  let createSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    findProjectsBySlugSpy = vi.spyOn(apiClient, "findProjectsBySlug");
    findProjectsBySlugSpy.mockImplementation((slug: string) =>
      Promise.resolve({
        projects: [],
        orgs: [{ slug, name: slug }],
      }),
    );
    createSpy = vi.spyOn(apiClient, "createMetricAlertRule");
    setOrgRegion("test-org", DEFAULT_SENTRY_URL);
    setOrgRegion("my-org", DEFAULT_SENTRY_URL);
  });

  afterEach(() => {
    findProjectsBySlugSpy.mockRestore();
    createSpy.mockRestore();
  });

  test("rejects unsupported dataset", async () => {
    await expect(
      run(
        createContext(),
        { dataset: "unknown" },
        "test-org/backend",
        "Metric Rule",
        "event.type:error",
        TRIGGER,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test.each([
    [
      "blank name",
      { name: "   ", query: "event.type:error", aggregate: "count()" },
    ],
    [
      "blank query",
      { name: "Metric Rule", query: "   ", aggregate: "count()" },
    ],
    [
      "blank aggregate",
      { name: "Metric Rule", query: "event.type:error", aggregate: "   " },
    ],
  ])("rejects %s", async (_, overrides) => {
    await expect(
      run(
        createContext(),
        { aggregate: overrides.aggregate },
        "test-org/backend",
        overrides.name,
        overrides.query,
        TRIGGER,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test.each([
    ["no trigger", ["test-org/backend", "Metric Rule", "event.type:error"]],
    ["no query or trigger", ["test-org/backend", "Metric Rule"]],
  ])("fails with %s before any request", async (_, args) => {
    const error = await run(createContext(), {}, ...args).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toContain(
      "<org>/<project>[,<project>...] <name> <query> <trigger...>",
    );
    expect(findProjectsBySlugSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  test.each([
    ["an organization", "test-org/"],
    ["a bare organization slug", "test-org"],
  ])("rejects %s without a project", async (_, target) => {
    await expect(
      run(
        createContext(),
        {},
        target,
        "Metric Rule",
        "event.type:error",
        TRIGGER,
      ),
    ).rejects.toThrow("A metric alert rule needs at least one project.");
    expect(createSpy).not.toHaveBeenCalled();
  });

  test("accepts the old flags in place of the arguments", async () => {
    const context = createContext();

    await run(
      context,
      {
        name: "Metric Rule",
        query: "event.type:error",
        trigger: [TRIGGER],
        project: ["web,api"],
      },
      "test-org/",
    );

    expect(jsonOutput(context)).toMatchObject({
      org: "test-org",
      name: "Metric Rule",
      body: {
        name: "Metric Rule",
        query: "event.type:error",
        projects: ["web", "api"],
        triggers: [{ alertThreshold: 100 }],
      },
    });
  });

  test("adds --project to the projects in the target", async () => {
    const context = createContext();

    await run(
      context,
      { project: ["web", "api"] },
      "test-org/web",
      "Metric Rule",
      "event.type:error",
      TRIGGER,
    );

    expect(jsonOutput(context)).toMatchObject({
      body: { projects: ["web", "api"] },
    });
  });

  test.each([
    ["name", { name: "Other" }],
    ["query", { query: "level:error" }],
    ["trigger", { trigger: [TRIGGER] }],
  ])("rejects the %s passed both ways", async (field, flags) => {
    await expect(
      run(
        createContext(),
        flags,
        "test-org/backend",
        "Metric Rule",
        "event.type:error",
        TRIGGER,
      ),
    ).rejects.toThrow(`Pass the ${field} as an argument or with --${field}`);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test("dry run does not call create API", async () => {
    await run(
      createContext(),
      {},
      "test-org/backend",
      "Metric Rule",
      "event.type:error",
      TRIGGER,
    );

    expect(createSpy).not.toHaveBeenCalled();
  });

  test("finds the organization of a bare project slug", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "shared",
          name: "Shared Project",
          orgSlug: "project-owner",
        },
      ],
      orgs: [
        { slug: "shared", name: "Shared Org" },
        { slug: "project-owner", name: "Project Owner" },
      ],
    });
    setOrgRegion("project-owner", DEFAULT_SENTRY_URL);
    const context = createContext();

    await run(
      context,
      {},
      "shared",
      "Metric Rule",
      "event.type:error",
      TRIGGER,
    );

    expect(jsonOutput(context)).toMatchObject({
      org: "project-owner",
      body: { projects: ["shared"] },
    });
  });

  test("dry run JSON includes the defaults, every project and optional fields", async () => {
    const context = createContext();

    await run(
      context,
      { environment: "prod", owner: "team:ops" },
      "test-org/frontend,backend,api",
      "Metric Rule",
      "event.type:error",
      TRIGGER,
    );

    expect(findProjectsBySlugSpy).not.toHaveBeenCalled();
    expect(jsonOutput(context)).toEqual({
      org: "test-org",
      name: "Metric Rule",
      dryRun: true,
      body: {
        name: "Metric Rule",
        query: "event.type:error",
        aggregate: "count()",
        dataset: "spans",
        timeWindow: 60,
        triggers: [{ alertThreshold: 100 }],
        projects: ["frontend", "backend", "api"],
        environment: "prod",
        owner: "team:ops",
      },
    });
    expect(createSpy).not.toHaveBeenCalled();
  });

  test.each([
    ["one argument each", [TRIGGER, '{"alertThreshold":50,"label":"warning"}']],
    [
      "one JSON array",
      [`[${TRIGGER},{"alertThreshold":50,"label":"warning"}]`],
    ],
  ])("reads triggers passed as %s", async (_, triggers) => {
    const context = createContext();

    await run(
      context,
      {},
      "test-org/backend",
      "Metric Rule",
      "event.type:error",
      ...triggers,
    );

    const output = jsonOutput(context) as { body: { triggers: unknown[] } };
    expect(output.body.triggers).toHaveLength(2);
  });

  test("calls create API with parsed trigger payload", async () => {
    createSpy.mockResolvedValue({
      id: "77",
      name: "Metric Rule",
      status: 0,
    });

    await run(
      createContext(),
      { dataset: "errors", "time-window": 5, "dry-run": false },
      "test-org/backend",
      "Metric Rule",
      "event.type:error",
      TRIGGER,
    );

    expect(createSpy).toHaveBeenCalledWith("test-org", {
      name: "Metric Rule",
      query: "event.type:error",
      aggregate: "count()",
      dataset: "errors",
      timeWindow: 5,
      triggers: [{ alertThreshold: 100 }],
      projects: ["backend"],
    });
  });

  test("routes --dataset transactions to spans with is_transaction:true and a tip", async () => {
    const context = createContext();
    createSpy.mockResolvedValue({
      id: "77",
      name: "Metric Rule",
      status: 0,
    });

    await run(
      context,
      {
        aggregate: "p95(span.duration)",
        dataset: "transactions",
        "time-window": 5,
        "dry-run": false,
      },
      "test-org/backend",
      "Metric Rule",
      "environment:prod",
      TRIGGER,
    );

    expect(createSpy).toHaveBeenCalledWith("test-org", {
      name: "Metric Rule",
      query: "environment:prod is_transaction:true",
      aggregate: "p95(span.duration)",
      dataset: "spans",
      timeWindow: 5,
      triggers: [{ alertThreshold: 100 }],
      projects: ["backend"],
    });
    expect(context.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining("is_transaction:true"),
    );
  });
});
