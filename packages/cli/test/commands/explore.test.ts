/**
 * Tests for `sentry explore` command.
 *
 * Verifies target resolution (org, org/project, bare slug, auto-detect),
 * API call parameters, output formatting, pagination, and dataset handling.
 */

import { execFileSync } from "node:child_process";
import { buildApplication, run } from "@stricli/core";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
import { exploreCommand as eventExploreCommand } from "../../src/commands/event/explore.js";
import { exploreCommand } from "../../src/commands/explore.js";
import { exploreCommand as logExploreCommand } from "../../src/commands/log/explore.js";
import { exploreCommand as metricExploreCommand } from "../../src/commands/metric/explore.js";
import { exploreCommand as replayExploreCommand } from "../../src/commands/replay/explore.js";
import { exploreCommand as spanExploreCommand } from "../../src/commands/span/explore.js";
// Registers the route map that sibling subcommand names are read from.
import "../../src/app.js";
import { buildContext } from "../../src/context.js";
import { createSentrySDK } from "../../src/index.js";

vi.mock("../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../src/lib/api-client.js";

vi.mock("../../src/lib/db/pagination.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/db/pagination.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as paginationDb from "../../src/lib/db/pagination.js";
import { classifySilenced } from "../../src/lib/error-reporting.js";
import {
  ApiError,
  ContextError,
  isUserError,
  ValidationError,
} from "../../src/lib/errors.js";
import { DEFAULT_REPLAY_EXPLORE_FIELDS } from "../../src/lib/replay-search.js";

vi.mock("../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../src/lib/resolve-target.js";
import { parsePeriod } from "../../src/lib/time-range.js";
import type { ReplayListItem } from "../../src/types/replay.js";
import { useTestConfigDir } from "../helpers.js";

useTestConfigDir("explore-test-");

type ExploreFunc = (
  this: unknown,
  flags: Record<string, unknown>,
  ...args: unknown[]
) => Promise<void>;

let func: ExploreFunc;

function createContext() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  return {
    context: {
      stdout: {
        write: vi.fn((s: string) => {
          stdoutChunks.push(s);
        }),
        isTTY: true,
      },
      stderr: {
        write: vi.fn((s: string | Uint8Array) => {
          stderrChunks.push(
            typeof s === "string" ? s : new TextDecoder().decode(s),
          );
          return true;
        }),
      },
      cwd: "/tmp/test-explore",
      commandPrefix: ["sentry", "explore"],
    },
    getStdout: () => stdoutChunks.join(""),
    getStderr: () => stderrChunks.join(""),
  };
}

const MOCK_EVENTS_RESPONSE = {
  data: [
    { title: "TypeError: Cannot read property 'foo'", "count()": 1234 },
    { title: "ReferenceError: bar is not defined", "count()": 567 },
  ],
  meta: {
    fields: { title: "string", "count()": "integer" },
    units: {},
  },
};

// Shape from events-timeseries responses, with anonymized values and timestamps.
const MOCK_TIME_SERIES_RESPONSE: Awaited<
  ReturnType<(typeof apiClient)["queryEventsTimeSeries"]>
> = {
  meta: {
    dataset: "errors",
    start: 1_735_689_600_000,
    end: 1_735_689_900_000,
  },
  timeSeries: [
    {
      yAxis: "count()",
      meta: { valueType: "integer", valueUnit: null, interval: 60_000 },
      values: [
        { timestamp: 1_735_689_600_000, value: 0, incomplete: false },
        {
          timestamp: 1_735_689_660_000,
          value: 12,
          incomplete: true,
          incompleteReason: "INGESTION_PENDING",
          sampleCount: 6,
          sampleRate: 0.5,
          confidence: "low",
        },
        {
          timestamp: 1_735_689_720_000,
          value: null,
          incomplete: true,
          incompleteReason: "NOT_ELAPSED",
          sampleCount: 0,
          sampleRate: null,
          confidence: null,
        },
      ],
    },
  ],
};

const MOCK_REPLAYS_RESPONSE: ReplayListItem[] = [
  {
    id: "346789a703f6454384f1de473b8b9fcc",
    count_dead_clicks: 1,
    count_errors: 2,
    count_rage_clicks: 3,
    duration: 125,
    error_ids: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    info_ids: [],
    started_at: "2025-01-30T14:32:15+00:00",
    tags: {},
    trace_ids: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
    urls: ["/checkout"],
    user: { email: "user@example.com" },
    warning_ids: [],
    releases: [],
  },
];

let queryEventsSpy: MockInstance<(typeof apiClient)["queryEvents"]>;
let queryEventsTimeSeriesSpy: MockInstance<
  (typeof apiClient)["queryEventsTimeSeries"]
>;
let queryMetricsMetaSpy: MockInstance<(typeof apiClient)["queryMetricsMeta"]>;
let listReplaysSpy: MockInstance<(typeof apiClient)["listReplays"]>;
let resolveTargetSpy: MockInstance<
  (typeof resolveTarget)["resolveOrgOptionalTarget"]
>;
let resolveProjectIdSpy: MockInstance<
  (typeof resolveTarget)["resolveLogProjectId"]
>;
let resolveCursorSpy: MockInstance<(typeof paginationDb)["resolveCursor"]>;
let advancePaginationStateSpy: MockInstance<
  (typeof paginationDb)["advancePaginationState"]
>;
let hasPreviousPageSpy: MockInstance<(typeof paginationDb)["hasPreviousPage"]>;

const MOCK_METRICS_META = [
  { name: "llm.token_usage", type: "distribution", unit: "none" },
  { name: "cache.hit_rate", type: "distribution", unit: "none" },
];

beforeEach(async () => {
  func = (await exploreCommand.loader()) as unknown as ExploreFunc;

  queryEventsSpy = vi.spyOn(apiClient, "queryEvents");
  queryEventsSpy.mockResolvedValue({
    data: MOCK_EVENTS_RESPONSE,
  });
  queryEventsTimeSeriesSpy = vi.spyOn(apiClient, "queryEventsTimeSeries");
  queryEventsTimeSeriesSpy.mockResolvedValue(MOCK_TIME_SERIES_RESPONSE);
  queryMetricsMetaSpy = vi.spyOn(apiClient, "queryMetricsMeta");
  queryMetricsMetaSpy.mockResolvedValue(MOCK_METRICS_META);
  listReplaysSpy = vi.spyOn(apiClient, "listReplays");
  listReplaysSpy.mockResolvedValue({
    data: MOCK_REPLAYS_RESPONSE,
  });

  // Default: resolveOrgOptionalTarget returns org-only (auto-detect)
  resolveTargetSpy = vi.spyOn(resolveTarget, "resolveOrgOptionalTarget");
  resolveTargetSpy.mockResolvedValue({ org: "test-org" });
  // Default: the project ID can't be resolved, so queries fall back to slugs.
  resolveProjectIdSpy = vi.spyOn(resolveTarget, "resolveLogProjectId");
  resolveProjectIdSpy.mockResolvedValue(undefined);

  resolveCursorSpy = vi.spyOn(paginationDb, "resolveCursor").mockReturnValue({
    cursor: undefined,
    direction: "next" as const,
  });
  advancePaginationStateSpy = vi
    .spyOn(paginationDb, "advancePaginationState")
    .mockReturnValue(undefined);
  hasPreviousPageSpy = vi
    .spyOn(paginationDb, "hasPreviousPage")
    .mockReturnValue(false);
});

afterEach(() => {
  queryEventsSpy.mockRestore();
  queryEventsTimeSeriesSpy.mockRestore();
  queryMetricsMetaSpy.mockRestore();
  listReplaysSpy.mockRestore();
  resolveTargetSpy.mockRestore();
  resolveProjectIdSpy.mockRestore();
  resolveCursorSpy.mockRestore();
  advancePaginationStateSpy.mockRestore();
  hasPreviousPageSpy.mockRestore();
});

const DEFAULT_FLAGS = {
  limit: 25,
  dataset: "errors",
  period: parsePeriod("24h"),
  json: false,
  fresh: false,
};

const TIME_SERIES_FLAGS = {
  ...DEFAULT_FLAGS,
  limit: undefined,
  "time-series": "auto",
};

async function runExploreArgs(args: string[]) {
  const { context, getStdout, getStderr } = createContext();
  const cliContext = {
    ...buildContext(process).forCommand({ prefix: ["sentry", "explore"] }),
    ...context,
    process: {
      ...process,
      // Keep the real stream's members but capture what Stricli writes.
      stderr: new Proxy(process.stderr, {
        get: (target, key) =>
          key === "write" ? context.stderr.write : Reflect.get(target, key),
      }),
      exitCode: undefined,
    },
  };
  await run(
    buildApplication(exploreCommand, { name: "explore" }),
    args,
    cliContext,
  );
  return { getStdout, getStderr, exitCode: cliContext.process.exitCode };
}

const parseExploreDataset = (
  exploreCommand.parameters.flags!["dataset"] as {
    parse: (value: string) => string;
  }
).parse;

describe("sentry explore", () => {
  describe("dataset parsing", () => {
    test.each(["transaction", "transactions"])(
      "accepts %s as the legacy transactions view",
      (dataset) => {
        expect(parseExploreDataset(dataset)).toBe(dataset);
      },
    );
  });

  describe("aggregates on Sentry Local", () => {
    test.each([
      [{}, "event", "-F 'id' -F 'title' -F 'timestamp'"],
      [
        { dataset: "spans", query: "process:web" },
        "span",
        "--query='process:web' -F 'span.op' -F 'span.description' -F 'span.duration'",
      ],
      [
        { field: ["title", "count()"], sort: "-count()" },
        "event",
        "-F 'title'",
      ],
      [{ field: ["title"], sort: "-count()" }, "event", "-F 'title'"],
      [
        { field: ["title", "count()"], "time-series": "15m" },
        "event",
        "-F 'title'",
      ],
      [
        {
          dataset: "spans",
          field: ["span.op", "count()"],
          "cross-query": ["logs:severity:error"],
        },
        "span",
        "-F 'span.op'",
      ],
    ])("suggests plain fields for %j", async (flags, noun, suggested) => {
      resolveTargetSpy.mockResolvedValue({ org: "@local", project: "web" });
      const { context } = createContext();

      const refused = await func
        .call(context, { ...DEFAULT_FLAGS, ...flags }, "@local/web")
        .catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ValidationError);
      expect((refused as Error).message.split("\n").at(-1)).toBe(
        `  sentry ${noun} explore '@local/web' ${suggested}`,
      );
      expect(queryEventsSpy).not.toHaveBeenCalled();
    });
  });

  describe("target resolution", () => {
    test("`<org>/` uses org without project filter", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org" });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS, "my-org/");

      expect(resolveTargetSpy).toHaveBeenCalledWith(
        { type: "org-all", org: "my-org" },
        "/tmp/test-explore",
        "explore",
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({ query: undefined }),
      );
    });

    test("`<org>/<project>` falls back to project:<slug> without a project ID", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS, "my-org/cli");

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({ query: "project:cli" }),
      );
    });

    test("`<org>/<project>` with --query merges project filter and user query", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, query: "level:error" },
        "my-org/cli",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({ query: "project:cli (level:error)" }),
      );
    });

    test("bare slug resolves project across orgs and adds project filter", async () => {
      resolveTargetSpy.mockResolvedValue({
        org: "test-org",
        project: "test-project",
      });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS, "cli");

      expect(resolveTargetSpy).toHaveBeenCalledWith(
        { type: "project-search", projectSlug: "cli" },
        "/tmp/test-explore",
        "explore",
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ query: "project:test-project" }),
      );
    });

    test("auto-detects org when no target provided", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS);

      expect(resolveTargetSpy).toHaveBeenCalledWith(
        { type: "auto-detect" },
        "/tmp/test-explore",
        "explore",
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ query: undefined }),
      );
    });

    test("throws ContextError when resolution fails", async () => {
      resolveTargetSpy.mockRejectedValue(
        new ContextError("Organization", "sentry explore <target>", [
          "SENTRY_ORG environment variable",
          "sentry cli defaults",
        ]),
      );
      const { context } = createContext();

      await expect(func.call(context, DEFAULT_FLAGS)).rejects.toThrow(
        "Organization",
      );
    });
  });

  describe("project scoping", () => {
    test("scopes table queries by project ID instead of project:<slug>", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      resolveProjectIdSpy.mockResolvedValue(42);
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, query: "level:error", environment: ["prod"] },
        "my-org/cli",
      );

      expect(resolveProjectIdSpy).toHaveBeenCalledWith("my-org", "cli");
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({
          projectId: 42,
          query: "environment:prod (level:error)",
        }),
      );
    });

    test("scopes time series by project ID", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      resolveProjectIdSpy.mockResolvedValue(42);
      const { context } = createContext();

      await func.call(context, TIME_SERIES_FLAGS, "my-org/cli");

      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({ projectId: 42, query: undefined }),
      );
    });

    test("passes the project ID to --metric discovery", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      resolveProjectIdSpy.mockResolvedValue(42);
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          metric: "llm.token_usage",
        },
        "my-org/cli",
      );

      expect(queryMetricsMetaSpy).toHaveBeenCalledWith("my-org", {
        statsPeriod: "24h",
        project: "cli",
        projectId: 42,
      });
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({ projectId: 42, query: undefined }),
      );
    });

    test("does not resolve a project ID for org-wide or replay queries", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org" });
      const { context } = createContext();
      await func.call(context, DEFAULT_FLAGS, "my-org/");

      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "replays" },
        "my-org/cli",
      );

      expect(resolveProjectIdSpy).not.toHaveBeenCalled();
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "my-org",
        expect.objectContaining({ projectId: undefined }),
      );
    });
  });

  describe("API call parameters", () => {
    test.each(["errors", "spans", "logs"])(
      "accepts boolean queries through the %s command parser",
      async (dataset) => {
        resolveTargetSpy.mockResolvedValue({
          org: "test-org",
          project: "backend",
        });
        const query =
          "(span.op:http.client OR span.status:internal_error) AND !has:release";
        const context = {
          ...buildContext(process).forCommand({
            prefix: ["sentry", "explore"],
          }),
          ...createContext().context,
          process: { ...process, exitCode: undefined },
        };
        await run(
          buildApplication(exploreCommand, { name: "explore" }),
          [
            "test-org/backend",
            "--dataset",
            dataset,
            "-F",
            "count()",
            "-q",
            query,
            "--environment",
            "production",
            "--json",
          ],
          context,
        );
        expect(context.process.exitCode).toBe(0);
        expect(queryEventsSpy).toHaveBeenCalledWith(
          "test-org",
          expect.objectContaining({
            dataset,
            query: `project:backend (environment:production (${query}))`,
          }),
        );
      },
    );

    test("scopes both OR branches when transactions already appears in one branch", async () => {
      resolveTargetSpy.mockResolvedValue({
        org: "test-org",
        project: "backend",
      });
      const { context } = createContext();
      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "transactions",
          environment: ["production"],
          query: "is_transaction:true OR span.op:http.client",
        },
        "test-org/backend",
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "spans",
          query:
            "project:backend (environment:production is_transaction:true (is_transaction:true OR span.op:http.client))",
        }),
      );
    });

    test("keeps Events syntax repairs without rewriting boolean operators", async () => {
      const { context } = createContext();
      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "spans",
          query: "project:123 OR span.op:[http.client,http.server,]",
        },
        "test-org/",
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          query: "project_id:123 OR span.op:[http.client,http.server]",
        }),
      );
    });

    test.each([
      "count_if(`release:example`,value,request_duration,distribution,none)",
      "equation|count_if(`release:example`,value,request_duration,distribution,none) + count_if(`!release:example`,value,request_duration,distribution,none)",
    ])(
      "passes valid advanced metrics expressions to the backend: %s",
      async (field) => {
        const { context } = createContext();
        await func.call(
          context,
          { ...DEFAULT_FLAGS, dataset: "tracemetrics", field: [field] },
          "test-org/",
        );
        expect(queryEventsSpy).toHaveBeenCalledWith(
          "test-org",
          expect.objectContaining({
            dataset: "tracemetrics",
            fields: [field],
          }),
        );
      },
    );
    test("passes default fields and dataset when none specified", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS, "test-org/");

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["title", "count()"],
          dataset: "errors",
        }),
      );
    });

    test("passes custom fields from --field flag", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          field: ["transaction", "p50(span.duration)"],
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["transaction", "p50(span.duration)"],
        }),
      );
    });

    test("passes custom dataset", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "spans" },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ dataset: "spans" }),
      );
    });

    test("routes transactions through spans with an automatic filter", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "transactions",
          query: "environment:production",
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "spans",
          fields: ["transaction", "count()"],
          query: "is_transaction:true (environment:production)",
        }),
      );
    });

    test("does not duplicate an explicit transaction filter", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "transactions",
          query: "is_transaction:true",
        },
        "test-org/cli",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "spans",
          query: "project:cli (is_transaction:true)",
        }),
      );
    });

    test("passes user query unchanged when no project filter", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, query: "is:unresolved" },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ query: "is:unresolved" }),
      );
    });

    test("passes limit", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(context, { ...DEFAULT_FLAGS, limit: 100 }, "test-org/");

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ limit: 100 }),
      );
    });

    test("routes replay dataset queries through the replay index API", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "replays",
          environment: ["production,canary"],
          field: ["id", "user.email", "count_errors", "url"],
          sort: "-count_errors",
        },
        "test-org/cli",
      );

      expect(listReplaysSpy).toHaveBeenCalledWith("test-org", {
        cursor: undefined,
        fields: ["id", "user", "count_errors", "urls"],
        limit: 25,
        projectSlugs: ["cli"],
        query: "environment:[production,canary]",
        sort: "-count_errors",
        statsPeriod: "24h",
      });
      expect(queryEventsSpy).not.toHaveBeenCalled();
    });

    test("keeps OR in a replay query with --environment", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "replays",
          environment: ["production"],
          query: "platform:ios OR platform:android",
        },
        "test-org/cli",
      );

      expect(listReplaysSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          query: "environment:production platform:[ios,android]",
        }),
      );
    });

    test("passes replay query text without project: prefix (uses projectSlugs instead)", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "replays",
          query: "count_errors:>0",
        },
        "test-org/cli",
      );

      expect(listReplaysSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          projectSlugs: ["cli"],
          query: "count_errors:>0",
        }),
      );
    });

    test("requests trace_ids when replay fields derive count_traces", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "replays",
          field: ["id", "count_traces"],
        },
        "test-org/",
      );

      expect(listReplaysSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["id", "trace_ids"],
        }),
      );
    });
  });

  describe("time series", () => {
    test.each([
      {
        name: "--time-series before another flag",
        args: ["--time-series", "--period", "5m"],
      },
      { name: "-b at the end", args: ["--period", "5m", "-b"] },
    ])("uses automatic intervals with bare $name", async ({ args }) => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "-F",
        "count()",
        ...args,
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["count()"],
          dataset: "errors",
          statsPeriod: "5m",
          interval: "1m",
        }),
      );
      expect(JSON.parse(result.getStdout()).timeSeries).toEqual({
        ...MOCK_TIME_SERIES_RESPONSE,
        dataset: "errors",
      });
    });

    test.each([
      {
        timeSeries: "auto",
        period: "1h",
        interval: "1m",
        timeParams: { statsPeriod: "1h" },
      },
      {
        timeSeries: "15m",
        period: "2025-01-01T00:00:00Z..2025-01-01T01:00:00Z",
        interval: "15m",
        timeParams: {
          start: "2025-01-01T00:00:00.000Z",
          end: "2025-01-01T01:00:00.000Z",
        },
      },
    ])(
      "maps SDK timeSeries $timeSeries with period $period to API parameters",
      async ({ timeSeries, period, interval, timeParams }) => {
        const sdk = createSentrySDK({ cwd: "/tmp/test-explore" });
        await sdk.event.explore({
          target: "test-org/",
          field: ["count()"],
          timeSeries,
          period,
        });

        expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith("test-org", {
          fields: ["count()"],
          dataset: "errors",
          query: undefined,
          interval,
          ...timeParams,
        });
      },
    );

    test("keeps transaction, project, and environment scope on every temporal OR branch", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "web" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...TIME_SERIES_FLAGS,
          dataset: "transactions",
          environment: ["production"],
          query: "is_transaction:true OR span.op:http.server",
          field: ["p95(span.duration)"],
        },
        "test-org/web",
      );

      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["p95(span.duration)"],
          dataset: "spans",
          query:
            "project:web (environment:production is_transaction:true (is_transaction:true OR span.op:http.server))",
        }),
      );
    });

    test("explains a rejected temporal field without retrying or hiding the backend detail", async () => {
      const detail =
        "span is invalid for parameter 1 in count. Its a string type field, but it must be one of these types: {'number', 'duration'}";
      queryEventsTimeSeriesSpy.mockRejectedValue(
        new ApiError("Bad request", 400, detail),
      );

      const result = await runExploreArgs([
        "test-org/",
        "--time-series",
        "auto",
        "--dataset",
        "spans",
        "-F",
        "count(span)",
      ]);

      expect(result.exitCode).not.toBe(0);
      expect(result.getStderr()).toContain(detail);
      expect(result.getStderr()).toContain("Use count() to count spans");
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledTimes(1);
      expect(advancePaginationStateSpy).not.toHaveBeenCalled();
      expect(result.getStdout()).toBe("");
    });

    test("resolves --metric with the requested aggregation and time window", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "web" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...TIME_SERIES_FLAGS,
          metric: "cache.hit_rate",
          agg: "avg",
          period: parsePeriod("7d"),
        },
        "test-org/web",
      );

      expect(queryMetricsMetaSpy).toHaveBeenCalledWith("test-org", {
        statsPeriod: "7d",
        project: "web",
      });
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["avg(value,cache.hit_rate,distribution,none)"],
          dataset: "tracemetrics",
          query: "project:web",
          statsPeriod: "7d",
        }),
      );
    });

    test("shows the public metrics name while querying raw aggregates without discovery", async () => {
      const aggregate =
        "count_if(`release:example`,value,request_duration,distribution,none)";
      const result = await runExploreArgs([
        "test-org/",
        "--time-series",
        "auto",
        "--dataset",
        "metrics",
        "-F",
        aggregate,
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: [aggregate],
          dataset: "tracemetrics",
        }),
      );
      expect(queryMetricsMetaSpy).not.toHaveBeenCalled();
      expect(result.getStdout()).toContain("Querying metrics in test-org");
      expect(result.getStdout()).not.toContain("tracemetrics");
      expect(result.getStdout()).not.toContain("Next:");
    });

    test("splits aggregates into their top groups by the non-aggregate fields", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "--time-series",
        "--dataset",
        "spans",
        "-F",
        "span.op",
        "-F",
        "p95(span.duration)",
        "--sort",
        "-p95(span.duration)",
        "-n",
        "3",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["p95(span.duration)"],
          dataset: "spans",
          groupBy: ["span.op"],
          sort: "-p95(span.duration)",
          limit: 3,
        }),
      );
    });

    test("ranks the groups like the table and leaves their count to the default", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "--time-series",
        "-F",
        "release",
        "-F",
        "count()",
      ]);

      expect(result.exitCode).toBe(0);
      const options = queryEventsTimeSeriesSpy.mock.calls[0]?.[1];
      expect(options).toMatchObject({
        fields: ["count()"],
        groupBy: ["release"],
      });
      expect(options?.limit).toBeUndefined();
      expect(options?.sort).toBe("-count()");
      expect(queryEventsSpy.mock.calls[0]?.[1]).toMatchObject({
        sort: "-count()",
        limit: 25,
      });
    });

    test("charts at most 10 groups, and the table keeps a larger --limit", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "-F",
        "release",
        "-F",
        "count()",
        "-n",
        "50",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsTimeSeriesSpy.mock.calls[0]?.[1]?.limit).toBe(10);
      expect(queryEventsSpy.mock.calls[0]?.[1]?.limit).toBe(50);
    });

    test("pages the table with --cursor and charts the same query", async () => {
      resolveCursorSpy.mockReturnValue({
        cursor: "1735689600:25:0",
        direction: "next",
      });

      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "-F",
        "release",
        "-F",
        "count()",
        "-c",
        "next",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsSpy.mock.calls[0]?.[1]?.cursor).toBe("1735689600:25:0");
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledOnce();
    });

    test("groups a resolved --metric by the other fields", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "web" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...TIME_SERIES_FLAGS,
          metric: "cache.hit_rate",
          agg: "avg",
          field: ["cache.key"],
        },
        "test-org/web",
      );

      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["avg(value,cache.hit_rate,distribution,none)"],
          dataset: "tracemetrics",
          groupBy: ["cache.key"],
        }),
      );
    });

    test.each([
      {
        name: "removed interval flag",
        args: ["--interval", "15m"],
        error: "No flag registered for --interval",
      },
      {
        name: "--time-series without an aggregate",
        args: ["--time-series", "auto", "-F", "project"],
        error: "--time-series sets the bucket size of the chart",
      },
      {
        name: "replays",
        args: ["--time-series", "auto", "--dataset", "replays"],
        error: "The replays dataset is only available as a table",
      },
      {
        name: "unsupported time-series interval",
        args: ["--time-series", "20s"],
        error: 'Invalid interval "20s"',
      },
    ])("rejects $name before querying the API", async ({ args, error }) => {
      const result = await runExploreArgs(["test-org/", ...args]);

      expect(result.exitCode).not.toBe(0);
      expect(result.getStderr()).toContain(error);
      expect(queryEventsTimeSeriesSpy).not.toHaveBeenCalled();
      expect(queryEventsSpy).not.toHaveBeenCalled();
      expect(queryMetricsMetaSpy).not.toHaveBeenCalled();
      expect(listReplaysSpy).not.toHaveBeenCalled();
    });

    test("returns the table and the chart of an aggregate query without --time-series", async () => {
      const result = await runExploreArgs(["test-org/", "--json"]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["title", "count()"],
          limit: 25,
        }),
      );
      expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["count()"],
          groupBy: ["title"],
          sort: "-count()",
          statsPeriod: "24h",
        }),
      );
      expect(JSON.parse(result.getStdout())).toEqual({
        table: {
          ...MOCK_EVENTS_RESPONSE,
          dataset: "errors",
          hasMore: false,
          hasPrev: false,
        },
        timeSeries: { ...MOCK_TIME_SERIES_RESPONSE, dataset: "errors" },
      });
    });

    test("shows the chart above the table", async () => {
      const result = await runExploreArgs(["test-org/"]);

      expect(result.exitCode).toBe(0);
      const output = result.getStdout();
      expect(output).toContain("Querying errors in test-org");
      expect(output.indexOf("Interval:")).toBeLessThan(
        output.indexOf("TypeError"),
      );
    });

    test("returns only the table of an aggregate query over a range too short for a chart", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "--period",
        "10s",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsTimeSeriesSpy).not.toHaveBeenCalled();
      expect(JSON.parse(result.getStdout())).toMatchObject({
        dataset: "errors",
        hasMore: false,
      });
    });

    test("rejects a range too short for the chart --time-series asks for", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "--period",
        "10s",
        "--time-series",
        "auto",
      ]);

      expect(result.exitCode).not.toBe(0);
      expect(result.getStderr()).toContain("at least 15 seconds");
      expect(queryEventsSpy).not.toHaveBeenCalled();
    });

    test("keeps a query without aggregates as a table of samples", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--json",
        "--dataset",
        "spans",
        "-F",
        "span.op",
        "-F",
        "span.duration",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsTimeSeriesSpy).not.toHaveBeenCalled();
      expect(JSON.parse(result.getStdout())).toMatchObject({
        dataset: "spans",
        hasMore: false,
      });
    });
  });

  describe("sort handling", () => {
    test("auto-sorts errors by first aggregate descending", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS, "test-org/");

      // Default fields are ["title", "count()"]; the errors dataset accepts
      // sort and needs a stable order for correct cursor pagination (#1519).
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ sort: "-count()" }),
      );
    });

    test("applies explicit sort on spans dataset", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "spans", sort: "-count()" },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ sort: "-count()", dataset: "spans" }),
      );
    });

    test("applies explicit sort on errors dataset", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "errors",
          field: ["failure.node", "count()"],
          sort: "-count()",
        },
        "test-org/",
      );

      // --sort + --limit must be a real top N, not an arbitrary subset (#1477).
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ sort: "-count()", dataset: "errors" }),
      );
    });

    test("auto-sorts metrics by their aggregate", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          field: ["sum(value,llm.token_usage,distribution,none)"],
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "tracemetrics",
          sort: "-sum(value,llm.token_usage,distribution,none)",
        }),
      );
    });

    test("applies explicit sort on logs dataset", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "logs",
          field: ["severity", "count()"],
          sort: "-count()",
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "logs",
          fields: ["severity", "count()"],
          sort: "-count()",
        }),
      );
    });

    test("selects an aggregate sort column the user did not request", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "errors",
          field: ["failure.node", "count()"],
          sort: "-count_unique(user)",
        },
        "test-org/",
      );

      // Sentry 400s when the sort column is not selected, on every dataset.
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["failure.node", "count()", "count_unique(user)"],
          sort: "-count_unique(user)",
        }),
      );
    });

    test("applies auto-derived sort on errors for grouped aggregates", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "errors",
          field: ["task.name", "failure.node", "count()"],
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ sort: "-count()", dataset: "errors" }),
      );
    });

    test("defaults replay dataset sort to -started_at", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "replays" },
        "test-org/",
      );

      expect(listReplaysSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ sort: "-started_at" }),
      );
    });

    test("requests canonical replay API fields for default replay columns", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "replays" },
        "test-org/",
      );

      expect(listReplaysSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: [
            "id",
            "started_at",
            "duration",
            "count_errors",
            "count_rage_clicks",
            "count_dead_clicks",
            "urls",
            "user",
          ],
        }),
      );
    });
  });

  describe("backend expression recovery", () => {
    test.each(["spans", "transaction", "transactions"])(
      "explains how to count %s without retrying or hiding the failure",
      async (dataset) => {
        resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "web" });
        const detail =
          "span is invalid for parameter 1 in count. Its a string type field, but it must be one of these types: {'number', 'duration'}";
        queryEventsSpy.mockRejectedValue(
          new ApiError("Bad request", 400, detail),
        );
        const { context, getStdout } = createContext();

        const error = await func
          .call(
            context,
            {
              ...DEFAULT_FLAGS,
              dataset,
              field: ["span.op", "count(span)"],
              sort: "-count(span)",
            },
            "test-org/web",
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ValidationError);
        expect(error).toMatchObject({ field: "field" });
        expect((error as Error).message).toContain(detail);
        expect((error as Error).message).toContain('--field "count(span)"');
        expect((error as Error).message).toContain('dataset "spans"');
        expect((error as Error).message).toContain(
          "Use count() to count spans",
        );
        expect(isUserError(error)).toBe(true);
        expect(classifySilenced(error)).toBeNull();
        expect(queryEventsSpy).toHaveBeenCalledTimes(1);
        expect(queryEventsSpy).toHaveBeenCalledWith(
          "test-org",
          expect.objectContaining({
            dataset: "spans",
            fields: ["span.op", "count(span)"],
            sort: "-count(span)",
          }),
        );
        expect(advancePaginationStateSpy).not.toHaveBeenCalled();
        expect(getStdout()).toBe("");
      },
    );

    test.each(["min", "max"])(
      "preserves earliest/latest intent and units for logs %s(timestamp)",
      async (aggregate) => {
        resolveTargetSpy.mockResolvedValue({ org: "test-org" });
        const detail = `timestamp is invalid for parameter 1 in ${aggregate}. Its a string type field, but it must be one of these types: {'number'}`;
        queryEventsSpy.mockRejectedValue(
          new ApiError("Bad request", 400, detail),
        );
        const { context } = createContext();

        const error = await func
          .call(
            context,
            {
              ...DEFAULT_FLAGS,
              dataset: "logs",
              field: ["severity", `${aggregate}(timestamp)`],
            },
            "test-org/",
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ValidationError);
        expect((error as Error).message).toContain(detail);
        expect((error as Error).message).toContain(
          `${aggregate}(timestamp_precise)`,
        );
        expect((error as Error).message).toContain(
          "Unix timestamps in nanoseconds",
        );
      },
    );

    test("identifies an unsupported function supplied only through --sort", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockRejectedValue(
        new ApiError("Bad request", 400, "Unknown function p10"),
      );
      const { context } = createContext();

      const error = await func
        .call(
          context,
          {
            ...DEFAULT_FLAGS,
            dataset: "spans",
            field: ["span.op", "count()"],
            sort: "-p10(span.duration)",
          },
          "test-org/",
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ field: "sort" });
      expect((error as Error).message).toContain(
        '--sort "-p10(span.duration)"',
      );
      expect((error as Error).message).toContain("Unknown function p10");
      expect((error as Error).message).toContain(
        "the command's --help includes usage examples",
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["span.op", "count()", "p10(span.duration)"],
          sort: "-p10(span.duration)",
        }),
      );
    });

    test("identifies an unsupported function supplied through --field", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockRejectedValue(
        new ApiError("Bad request", 400, "Unknown function p10"),
      );
      const { context } = createContext();

      const error = await func
        .call(
          context,
          { ...DEFAULT_FLAGS, dataset: "logs", field: ["p10(duration)"] },
          "test-org/",
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ValidationError);
      expect((error as Error).message).toContain('--field "p10(duration)"');
      expect((error as Error).message).toContain('dataset "logs"');
      expect((error as Error).message).not.toContain("attribute list");
    });

    const rejectedArgument = (fn: string, argument: string, hint?: string) => ({
      code: "invalid_function_argument",
      functionArgument: {
        function: fn,
        argument,
        ...(hint === undefined ? {} : { hint }),
      },
    });
    const rejectedArgumentError = (
      detail: string,
      fn: string,
      argument: string,
      hint?: string,
    ) =>
      new ApiError(
        "Bad request",
        400,
        detail,
        undefined,
        rejectedArgument(fn, argument, hint),
      );

    test.each([
      [
        "a string attribute in a numeric aggregate",
        { dataset: "spans", field: ["span.op", "p75(cart.total)"] },
        rejectedArgumentError(
          "cart.total is invalid for parameter 1 in p75. Its a string type field, but it must be one of these types: {'number'}",
          "p75",
          "cart.total",
        ),
        '--field "p75(cart.total)"',
        "tags[cart.total,number]; to check the key and its type, run: sentry attribute list <org>/ cart.total --dataset spans",
      ],
      [
        "the server's hint for transaction.duration on transactions",
        {
          dataset: "transactions",
          field: ["transaction", "sum(transaction.duration)"],
          sort: "-sum(transaction.duration)",
        },
        rejectedArgumentError(
          "transaction.duration is invalid for parameter 1 in sum. Its a string type field, but it must be one of these types: {'number', 'duration'}",
          "sum",
          "transaction.duration",
          "Use span.duration instead of transaction.duration on the spans dataset.",
        ),
        '--field "sum(transaction.duration)" for dataset "spans"',
        "Use span.duration instead of transaction.duration on the spans dataset.",
      ],
      [
        "a generic hint for transaction.duration when the server sends none",
        { dataset: "transactions", field: ["sum(transaction.duration)"] },
        rejectedArgumentError(
          "transaction.duration is invalid for parameter 1 in sum. Its a string type field, but it must be one of these types: {'number', 'duration'}",
          "sum",
          "transaction.duration",
        ),
        '--field "sum(transaction.duration)" for dataset "spans"',
        'sum() does not accept transaction.duration on dataset "spans"',
      ],
      [
        "a timestamp aggregate on spans",
        { dataset: "spans", field: ["min(timestamp)"] },
        rejectedArgumentError(
          "timestamp is invalid for parameter 1 in min. Its a string type field, but it must be one of these types: {'number'}",
          "min",
          "timestamp",
        ),
        '--field "min(timestamp)"',
        'min() does not accept timestamp on dataset "spans"',
      ],
      [
        "a non-numeric errors column",
        { field: ["issue", "min(title)"] },
        rejectedArgumentError(
          "min(title): column argument invalid: title is not a numeric column",
          "min",
          "title",
        ),
        '--field "min(title)" for dataset "errors"',
        "Check the column name and its type.",
      ],
      [
        "an unknown errors column passed only through --sort",
        { field: ["device", "count()"], sort: "-avg(device.memory)" },
        rejectedArgumentError(
          "avg(device.memory): column argument invalid: device.memory is not a valid column",
          "avg",
          "device.memory",
        ),
        '--sort "-avg(device.memory)"',
        'avg() does not accept device.memory on dataset "errors"',
      ],
      [
        "an invalid conditional-count argument",
        { dataset: "logs", field: ["count_if(severity,equals,error)"] },
        rejectedArgumentError(
          "severity is not a valid argument for count_if",
          "count_if",
          "severity",
        ),
        '--field "count_if(severity,equals,error)"',
        "sentry attribute list <org>/ severity --dataset logs",
      ],
    ])(
      "attributes %s to the user's expression",
      async (_label, flags, apiError, rejected, hint) => {
        resolveTargetSpy.mockResolvedValue({ org: "test-org" });
        queryEventsSpy.mockRejectedValue(apiError);
        const { context } = createContext();

        const error = await func
          .call(context, { ...DEFAULT_FLAGS, ...flags }, "test-org/")
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ValidationError);
        expect((error as Error).message).toContain(apiError.detail);
        expect((error as Error).message).toContain(rejected);
        expect((error as Error).message).toContain(hint);
        expect((error as Error).message).not.toContain("timestamp_precise");
        expect(isUserError(error)).toBe(true);
      },
    );

    test.each([
      ["default fields", {}, "Unknown function count"],
      [
        "default fields with a user query",
        { query: "level:error" },
        "Unknown function count",
      ],
      [
        "an unrelated user field",
        { field: ["title"] },
        "Unknown function count",
      ],
      [
        "a query expression",
        { query: "p10(duration):>0" },
        "Unknown function p10",
      ],
      [
        "a rejected argument the user did not pass",
        { dataset: "spans", field: ["p75(span.duration)"] },
        "cart.total is invalid for parameter 1 in p75. Its a string type field",
        rejectedArgument("p75", "cart.total"),
      ],
      [
        "a rejected argument of a default field",
        { query: "level:error" },
        "min(title): column argument invalid: title is not a numeric column",
        rejectedArgument("min", "title"),
      ],
      [
        "a rejected argument from a server that sends no code",
        { dataset: "spans", field: ["p75(cart.total)"] },
        "cart.total is invalid for parameter 1 in p75. Its a string type field",
      ],
      [
        "an unknown rejection",
        { field: ["count()"] },
        "Invalid dataset configuration",
      ],
      [
        "a generated metric expression",
        {
          dataset: "tracemetrics",
          metric: "llm.token_usage",
          field: ["sum(value,llm.token_usage,distribution,none)"],
        },
        "Unknown function sum",
      ],
    ])(
      "preserves the API error for %s",
      async (_label, flags, detail, fields?) => {
        resolveTargetSpy.mockResolvedValue({ org: "test-org" });
        const original = new ApiError(
          "Bad request",
          400,
          detail,
          undefined,
          fields,
        );
        queryEventsSpy.mockRejectedValue(original);
        const { context } = createContext();

        await expect(
          func.call(context, { ...DEFAULT_FLAGS, ...flags }, "test-org/"),
        ).rejects.toBe(original);
        expect(isUserError(original)).toBe(false);
        expect(classifySilenced(original)).toBeNull();
      },
    );

    test("preserves non-400 errors even when their detail mentions a user field", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const original = new ApiError(
        "Server failure",
        500,
        "Unknown function p10",
      );
      queryEventsSpy.mockRejectedValue(original);
      const { context } = createContext();

      await expect(
        func.call(
          context,
          { ...DEFAULT_FLAGS, dataset: "spans", field: ["p10(span.duration)"] },
          "test-org/",
        ),
      ).rejects.toBe(original);
    });
  });

  describe("search syntax errors", () => {
    const detail =
      "Invalid quote at '*\"POST': quotes must enclose text or be escaped.";
    const flags = {
      ...DEFAULT_FLAGS,
      dataset: "spans",
      query: 'span.description:*"POST',
    };
    const parseError = (code?: string) =>
      new ApiError(
        "Bad request",
        400,
        detail,
        undefined,
        code === undefined ? {} : { code },
      );

    test("reports an unparseable --query as a query ValidationError", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockRejectedValue(parseError("invalid_search_query"));
      const { context } = createContext();

      const error = await func
        .call(context, flags, "test-org/")
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ field: "query" });
      expect((error as Error).message).toContain(detail);
      expect((error as Error).message).toContain("Check your --query syntax");
    });

    test("keeps the ApiError when the CLI built the query", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const original = parseError("invalid_search_query");
      queryEventsSpy.mockRejectedValue(original);
      const { context } = createContext();

      await expect(
        func.call(context, { ...DEFAULT_FLAGS, dataset: "spans" }, "test-org/"),
      ).rejects.toBe(original);
    });

    test("keeps the ApiError when the 400 has no code", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const original = parseError();
      queryEventsSpy.mockRejectedValue(original);
      const { context } = createContext();

      await expect(func.call(context, flags, "test-org/")).rejects.toBe(
        original,
      );
    });
  });

  describe("metrics dataset validation", () => {
    test("rejects standard aggregates on metrics dataset", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      const promise = func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          field: ["title", "count()"],
        },
        "test-org/",
      );

      await expect(promise).rejects.toThrow(ValidationError);
      await expect(promise).rejects.toThrow(/Invalid metrics aggregate/);
    });

    test("accepts valid tracemetrics aggregate format", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          field: [
            "gen_ai.request.model",
            "sum(value,llm.token_usage,distribution,none)",
          ],
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ dataset: "tracemetrics" }),
      );
    });

    test("lists the metrics by name without --metric or --field", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context, getStdout } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "tracemetrics", json: true },
        "test-org/",
      );

      expect(queryMetricsMetaSpy).toHaveBeenCalledWith("test-org", {
        statsPeriod: "24h",
        project: undefined,
      });
      expect(queryEventsSpy).not.toHaveBeenCalled();
      expect(JSON.parse(getStdout()).data).toEqual([
        {
          "metric.name": "cache.hit_rate",
          "metric.type": "distribution",
          "metric.unit": "none",
        },
        {
          "metric.name": "llm.token_usage",
          "metric.type": "distribution",
          "metric.unit": "none",
        },
      ]);
    });

    test("lists the metrics instead of a time series without --metric", async () => {
      const result = await runExploreArgs([
        "test-org/",
        "--time-series",
        "auto",
        "--dataset",
        "metrics",
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.getStdout()).toContain("llm.token_usage");
      expect(queryEventsTimeSeriesSpy).not.toHaveBeenCalled();
    });

    test("allows non-aggregate fields without tracemetrics format", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          field: ["gen_ai.request.model"],
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalled();
    });

    test("--metric auto-resolves metric type and unit", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          metric: "llm.token_usage",
        },
        "test-org/",
      );

      expect(queryMetricsMetaSpy).toHaveBeenCalledWith("test-org", {
        statsPeriod: "24h",
        project: undefined,
      });
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["sum(value,llm.token_usage,distribution,none)"],
          dataset: "tracemetrics",
        }),
      );
    });

    test("--metric with -F preserves grouping fields", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          metric: "llm.token_usage",
          field: ["gen_ai.request.model"],
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: [
            "gen_ai.request.model",
            "sum(value,llm.token_usage,distribution,none)",
          ],
        }),
      );
    });

    test("--metric takes the aggregation as agg(name)", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          metric: "p95(cache.hit_rate)",
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["p95(value,cache.hit_rate,distribution,none)"],
        }),
      );
    });

    test("rejects --agg with an aggregation in --metric", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await expect(
        func.call(
          context,
          { ...DEFAULT_FLAGS, metric: "p95(cache.hit_rate)", agg: "avg" },
          "test-org/",
        ),
      ).rejects.toThrow(ValidationError);
      expect(queryEventsSpy).not.toHaveBeenCalled();
    });

    test("warns that --agg without --metric has nothing to aggregate", async () => {
      const stderrSpy = vi.spyOn(process.stderr, "write");
      const result = await runExploreArgs([
        "test-org/",
        "--dataset",
        "metrics",
        "--agg",
        "p95",
      ]);

      expect(result.exitCode).toBe(0);
      expect(stderrSpy.mock.calls.join("")).toContain('write "p95(<metric>)"');
      expect(queryMetricsMetaSpy).toHaveBeenCalled();
      stderrSpy.mockRestore();
    });

    test("the deprecated --metric with --agg uses specified aggregation", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "tracemetrics",
          metric: "cache.hit_rate",
          agg: "avg",
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["avg(value,cache.hit_rate,distribution,none)"],
        }),
      );
    });

    test("--metric without --dataset metrics auto-switches to tracemetrics", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "errors",
          metric: "llm.token_usage",
        },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "tracemetrics",
          fields: ["sum(value,llm.token_usage,distribution,none)"],
        }),
      );
    });
  });

  describe("output", () => {
    test("renders human-readable table with results", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context, getStdout } = createContext();

      await func.call(context, DEFAULT_FLAGS, "test-org/");

      const output = getStdout();
      expect(output).toContain("errors");
      expect(output).toContain("test-org");
    });

    test("includes project in human header when target is org/project", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "my-org", project: "cli" });
      const { context, getStdout } = createContext();

      await func.call(context, DEFAULT_FLAGS, "my-org/cli");

      expect(getStdout()).toContain("my-org/cli");
    });

    test("preserves user --field order in table columns", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      // API returns fields in a different order than requested
      queryEventsSpy.mockResolvedValue({
        data: {
          data: [{ title: "Error A", "count_unique(user)": 5, "count()": 100 }],
          meta: {
            // Note: API returns in alphabetical-ish order, NOT request order
            fields: {
              "count_unique(user)": "integer",
              "count()": "integer",
              title: "string",
            },
          },
        },
      });
      const { context, getStdout } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          field: ["title", "count()", "count_unique(user)"],
        },
        "test-org/",
      );

      const output = getStdout();
      const titleIdx = output.indexOf("TITLE");
      const countIdx = output.indexOf("COUNT()");
      const uniqueIdx = output.indexOf("COUNT_UNIQUE(USER)");

      // All three columns must appear
      expect(titleIdx).toBeGreaterThan(-1);
      expect(countIdx).toBeGreaterThan(-1);
      expect(uniqueIdx).toBeGreaterThan(-1);

      // Order must match user input: TITLE < COUNT() < COUNT_UNIQUE(USER)
      expect(titleIdx).toBeLessThan(countIdx);
      expect(countIdx).toBeLessThan(uniqueIdx);
    });

    test("renders JSON output with envelope", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context, getStdout } = createContext();

      await func.call(context, { ...DEFAULT_FLAGS, json: true }, "test-org/");

      const parsed = JSON.parse(getStdout()).table;
      expect(parsed.data).toBeArray();
      expect(parsed.dataset).toBe("errors");
      expect(parsed.hasMore).toBe(false);
      expect(parsed.hasPrev).toBe(false);
      expect(parsed.meta).toBeDefined();
    });

    test("renders replay dataset JSON output with flattened replay rows", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context, getStdout } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "replays",
          field: ["id", "user.email", "count_errors", "url"],
          json: true,
        },
        "test-org/",
      );

      const parsed = JSON.parse(getStdout());
      expect(parsed.dataset).toBe("replays");
      expect(parsed.data[0]).toEqual({
        id: "346789a703f6454384f1de473b8b9fcc",
        "user.email": "user@example.com",
        count_errors: 2,
        url: "/checkout",
      });
    });

    test("shows empty message when no results", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockResolvedValue({
        data: { data: [], meta: { fields: {} } },
      });
      const { context, getStdout } = createContext();

      await func.call(context, DEFAULT_FLAGS, "test-org/");

      expect(getStdout()).toContain("No results matched the query.");
    });
  });

  describe("pagination", () => {
    test.runIf(process.platform !== "win32").each([
      {
        dataset: "errors",
        route: "event",
        command: eventExploreCommand,
        query: 'transaction:"GET /checkout"',
        field: ["title", "count()"],
      },
      {
        dataset: "tracemetrics",
        route: "metric",
        command: metricExploreCommand,
        query: "release:example",
        field: [
          "count_if(`release:example`,value,request_duration,distribution,none)",
        ],
      },
    ])(
      "a copied next-page hint preserves the query and fields for $dataset",
      async ({ dataset, route, command, query, field }) => {
        const actual = await vi.importActual<
          typeof import("../../src/lib/db/pagination.js")
        >("../../src/lib/db/pagination.js");
        resolveCursorSpy.mockImplementation(actual.resolveCursor);
        advancePaginationStateSpy.mockImplementation(
          actual.advancePaginationState,
        );
        hasPreviousPageSpy.mockImplementation(actual.hasPreviousPage);
        queryEventsSpy.mockResolvedValue({
          data: MOCK_EVENTS_RESPONSE,
          nextCursor: "page-2",
        });
        const { context, getStdout } = createContext();

        await func.call(
          context,
          { ...DEFAULT_FLAGS, dataset, query, field },
          "test-org/",
        );

        const hint = getStdout().match(
          /Next: (sentry [a-z]+ explore[^\n]+)/,
        )?.[1];
        expect(hint).toBeDefined();
        const args = execFileSync(
          "/bin/sh",
          ["-c", `sentry() { printf '%s\\0' "$@"; }\n${hint}`],
          { encoding: "utf8" },
        )
          .split("\0")
          .slice(0, -1);
        expect(args.slice(0, 2)).toEqual([route, "explore"]);
        const resumedContext = {
          ...buildContext(process).forCommand({
            prefix: ["sentry", route, "explore"],
          }),
          ...createContext().context,
          process: { ...process, exitCode: undefined },
        };
        await run(
          buildApplication(command, { name: "explore" }),
          args.slice(2),
          resumedContext,
        );
        expect(resumedContext.process.exitCode).toBe(0);

        expect(queryEventsSpy).toHaveBeenLastCalledWith(
          "test-org",
          expect.objectContaining({ query, fields: field, cursor: "page-2" }),
        );
      },
    );

    test("includes nextCursor in JSON when more results available", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
        nextCursor: "1735689600:0:1",
      });
      const { context, getStdout } = createContext();

      await func.call(context, { ...DEFAULT_FLAGS, json: true }, "test-org/");

      const parsed = JSON.parse(getStdout()).table;
      expect(parsed.hasMore).toBe(true);
      expect(parsed.nextCursor).toBe("1735689600:0:1");
    });

    test("advances pagination state after query", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
        nextCursor: "cursor123",
      });
      const { context } = createContext();

      await func.call(context, DEFAULT_FLAGS, "test-org/");

      expect(advancePaginationStateSpy).toHaveBeenCalledWith(
        "explore",
        expect.any(String),
        "next",
        "cursor123",
      );
    });

    test("preserves transactions in pagination hints", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
        nextCursor: "cursor123",
      });
      const { context, getStdout } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, dataset: "transactions" },
        "test-org/",
      );

      const output = getStdout();
      expect(output).toContain("sentry span explore test-org/ -c next");
      expect(output).toContain("is_transaction:true");
      expect(output).toContain("-F 'transaction'");
    });

    test("keeps the chart's bucket size in pagination hints", async () => {
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
        nextCursor: "cursor123",
      });
      const { context, getStdout } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, "time-series": "15m" },
        "test-org/",
      );

      expect(getStdout()).toContain("--time-series 15m");
    });

    test("omits replay default fields from pagination hints", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      listReplaysSpy.mockResolvedValue({
        data: MOCK_REPLAYS_RESPONSE,
        nextCursor: "cursor123",
      });
      const { context, getStdout } = createContext();

      await func.call(
        context,
        {
          ...DEFAULT_FLAGS,
          dataset: "replays",
          field: [...DEFAULT_REPLAY_EXPLORE_FIELDS],
        },
        "test-org/",
      );

      const output = getStdout();
      expect(output).toContain("sentry replay explore test-org/ -c next");
      expect(output).not.toContain("--dataset");
      expect(output).not.toContain('-F "id"');
      expect(output).not.toContain('-F "started_at"');
      expect(output).not.toContain('--sort "-started_at"');
    });
  });

  describe("validation", () => {
    test("translates --environment into query filter terms on non-replay datasets", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
      });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, environment: ["production"] },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ query: "environment:production" }),
      );
    });

    test("translates multiple --environment values into environment:[...] syntax", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
      });
      const { context } = createContext();

      await func.call(
        context,
        { ...DEFAULT_FLAGS, environment: ["production", "canary"] },
        "test-org/",
      );

      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          query: "environment:[production,canary]",
        }),
      );
    });

    test("rejects fields missing from the replay schema", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      const { context } = createContext();

      await expect(
        func.call(
          context,
          { ...DEFAULT_FLAGS, dataset: "replays", field: ["device.model_id"] },
          "test-org/",
        ),
      ).rejects.toThrow(ValidationError);
    });
  });
});

describe("sentry <noun> explore", () => {
  const NOUN_COMMANDS = [
    { route: "event", command: eventExploreCommand, dataset: "errors" },
    { route: "span", command: spanExploreCommand, dataset: "spans" },
    { route: "log", command: logExploreCommand, dataset: "logs" },
  ];

  async function runNounArgs(
    route: string,
    command: typeof exploreCommand,
    args: string[],
  ) {
    const { context, getStdout, getStderr } = createContext();
    const cliContext = {
      ...buildContext(process).forCommand({
        prefix: ["sentry", route, "explore"],
      }),
      ...context,
      process: {
        ...process,
        stderr: new Proxy(process.stderr, {
          get: (target, key) =>
            key === "write" ? context.stderr.write : Reflect.get(target, key),
        }),
        exitCode: undefined,
      },
    };
    await run(buildApplication(command, { name: route }), args, cliContext);
    return { getStdout, getStderr, exitCode: cliContext.process.exitCode };
  }

  test.each(NOUN_COMMANDS)(
    "$route explore queries $dataset without --dataset",
    async ({ route, command, dataset }) => {
      const result = await runNounArgs(route, command, [
        "test-org/",
        "-F",
        "count()",
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ dataset, fields: ["count()"] }),
      );
    },
  );

  test("a bare project slug named like a sibling command is a project", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "view" });

    const result = await runNounArgs("span", spanExploreCommand, [
      "view",
      "-F",
      "count()",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.getStderr()).not.toContain("subcommand");
    expect(queryEventsSpy).toHaveBeenCalledOnce();
  });

  describe("metric explore takes the metric as its positional", () => {
    const SUM_TOKENS = "sum(value,llm.token_usage,distribution,none)";

    test.each([
      { args: ["test-org/llm.token_usage"], target: { type: "org-all" } },
      {
        args: ["test-org/cli/llm.token_usage"],
        target: { type: "explicit", project: "cli" },
      },
      {
        args: ["test-org/cli", "llm.token_usage"],
        target: { type: "explicit", project: "cli" },
      },
      { args: ["test-org/", "llm.token_usage"], target: { type: "org-all" } },
      { args: ["llm.token_usage"], target: { type: "auto-detect" } },
      // Hidden, kept so existing scripts run
      {
        args: ["test-org/", "-m", "llm.token_usage"],
        target: { type: "org-all" },
      },
    ])("$args", async ({ args, target }) => {
      const result = await runNounArgs("metric", metricExploreCommand, [
        ...args,
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(resolveTargetSpy).toHaveBeenCalledWith(
        expect.objectContaining(target),
        expect.any(String),
        "metric explore",
        expect.any(String),
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          dataset: "tracemetrics",
          fields: [SUM_TOKENS],
        }),
      );
    });

    test.each([
      { args: ["button_click"], target: { type: "auto-detect" } },
      { args: ["test-org/", "button_click"], target: { type: "org-all" } },
    ])("a name without a dot: $args", async ({ args, target }) => {
      queryMetricsMetaSpy.mockResolvedValue([
        { name: "button_click", type: "counter", unit: "none" },
      ]);

      const result = await runNounArgs("metric", metricExploreCommand, [
        ...args,
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(resolveTargetSpy).toHaveBeenCalledWith(
        expect.objectContaining(target),
        expect.any(String),
        "metric explore",
        expect.any(String),
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["sum(value,button_click,counter,none)"],
        }),
      );
    });

    test.each([
      { flags: ["-F", SUM_TOKENS], fields: [SUM_TOKENS] },
      { flags: ["-m", "llm.token_usage"], fields: [SUM_TOKENS] },
    ])("a bare word names a project with $flags", async ({ flags, fields }) => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });

      const result = await runNounArgs("metric", metricExploreCommand, [
        "cli",
        ...flags,
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(resolveTargetSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "project-search",
          projectSlug: "cli",
        }),
        expect.any(String),
        "metric explore",
        expect.any(String),
      );
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({ fields }),
      );
    });

    test.each([["/cli"], ["My Project"]])(
      "%s names a project, and lists its metrics",
      async (arg) => {
        const result = await runNounArgs("metric", metricExploreCommand, [arg]);

        expect(result.exitCode).toBe(0);
        expect(resolveTargetSpy).toHaveBeenCalledWith(
          expect.objectContaining({ type: "project-search" }),
          expect.any(String),
          "metric explore",
          expect.any(String),
        );
        expect(result.getStdout()).toContain("llm.token_usage");
        expect(queryEventsSpy).not.toHaveBeenCalled();
      },
    );

    test("a target alone takes raw aggregates", async () => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });

      const result = await runNounArgs("metric", metricExploreCommand, [
        "test-org/cli",
        "-F",
        SUM_TOKENS,
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(resolveTargetSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: "explicit", project: "cli" }),
        expect.any(String),
        "metric explore",
        expect.any(String),
      );
      expect(queryMetricsMetaSpy).not.toHaveBeenCalled();
    });

    test("fails when the argument and --metric both name a metric", async () => {
      const result = await runNounArgs("metric", metricExploreCommand, [
        "test-org/llm.token_usage",
        "-m",
        "cache.hit_rate",
      ]);

      expect(result.exitCode).not.toBe(0);
      expect(result.getStderr()).toContain("Pass the metric once");
      expect(queryEventsSpy).not.toHaveBeenCalled();
    });

    test("lists the metrics without a metric or raw aggregates", async () => {
      const result = await runNounArgs("metric", metricExploreCommand, [
        "test-org/",
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.getStdout()).toContain("llm.token_usage");
      expect(result.getStdout() + result.getStderr()).toContain(
        "sentry metric explore test-org/ <metric-name>",
      );
      expect(queryEventsSpy).not.toHaveBeenCalled();
    });

    test("takes the aggregation around the metric name", async () => {
      const result = await runNounArgs("metric", metricExploreCommand, [
        "test-org/",
        "p95(cache.hit_rate)",
      ]);

      expect(result.exitCode).toBe(0);
      expect(queryEventsSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          fields: ["p95(value,cache.hit_rate,distribution,none)"],
        }),
      );
    });

    test("pagination hints name the metric after the target", async () => {
      queryEventsSpy.mockResolvedValue({
        data: MOCK_EVENTS_RESPONSE,
        nextCursor: "0:25:0",
      });

      const result = await runNounArgs("metric", metricExploreCommand, [
        "test-org/cache.hit_rate",
        "--agg",
        "avg",
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.getStdout() + result.getStderr()).toContain(
        "sentry metric explore test-org/ 'avg(cache.hit_rate)' -c next",
      );
    });

    test("--metric is hidden", () => {
      const flags = metricExploreCommand.parameters.flags as Record<
        string,
        { hidden?: boolean }
      >;
      expect(flags["metric"]?.hidden).toBe(true);
    });
  });

  test("replay explore lists replays", async () => {
    const result = await runNounArgs("replay", replayExploreCommand, [
      "test-org/",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(listReplaysSpy).toHaveBeenCalled();
    expect(queryEventsSpy).not.toHaveBeenCalled();
  });

  test("each command has only the flags of its dataset", () => {
    const flagsOf = (command: typeof exploreCommand) =>
      Object.keys(command.parameters.flags ?? {});

    for (const { command } of NOUN_COMMANDS) {
      expect(flagsOf(command)).not.toContain("dataset");
      expect(flagsOf(command)).not.toContain("metric");
      expect(flagsOf(command)).not.toContain("environment");
      expect(flagsOf(command)).toContain("time-series");
    }
    expect(flagsOf(metricExploreCommand)).toEqual(
      expect.arrayContaining(["metric", "agg", "time-series"]),
    );
    expect(flagsOf(replayExploreCommand)).not.toContain("time-series");
    expect(flagsOf(replayExploreCommand)).not.toContain("environment");
    expect(exploreCommand.parameters.flags).toMatchObject({
      environment: { hidden: true },
    });
    for (const command of [spanExploreCommand, exploreCommand]) {
      expect(flagsOf(command)).toContain("cross-query");
    }
    for (const command of [
      eventExploreCommand,
      logExploreCommand,
      metricExploreCommand,
      replayExploreCommand,
    ]) {
      expect(flagsOf(command)).not.toContain("cross-query");
    }
    expect(flagsOf(exploreCommand)).toEqual(
      expect.arrayContaining(["dataset", "metric", "agg", "time-series"]),
    );
  });

  test("span explore filters the table and the chart by cross event queries", async () => {
    queryEventsSpy.mockResolvedValue({
      data: MOCK_EVENTS_RESPONSE,
      nextCursor: "page-2",
    });

    const result = await runNounArgs("span", spanExploreCommand, [
      "test-org/",
      "-F",
      "span.op",
      "-F",
      "count()",
      "--cross-query",
      "spans:span.op:db",
      "--cross-query",
      "spans:span.duration:>1s",
      "--cross-query",
      "logs:severity:error",
    ]);

    expect(result.exitCode).toBe(0);
    const crossEventQueries = {
      spans: ["span.op:db", "span.duration:>1s"],
      logs: ["severity:error"],
      metrics: [],
    };
    expect(queryEventsSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({ crossEventQueries }),
    );
    expect(queryEventsTimeSeriesSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({ crossEventQueries }),
    );
    expect(result.getStdout()).toMatch(
      /Next: sentry span explore .*--cross-query 'spans:span\.op:db' --cross-query 'spans:span\.duration:>1s' --cross-query 'logs:severity:error'/,
    );
  });

  test.each([
    { value: "traces:trace:abc", message: "Unknown dataset 'traces'" },
    { value: "severity", message: "Unknown dataset 'severity'" },
    { value: "logs:", message: "has no query after 'logs:'" },
  ])(
    "span explore rejects --cross-query $value",
    async ({ value, message }) => {
      const result = await runNounArgs("span", spanExploreCommand, [
        "test-org/",
        "--cross-query",
        value,
      ]);

      expect(result.exitCode).not.toBe(0);
      expect(result.getStderr()).toContain(message);
      expect(queryEventsSpy).not.toHaveBeenCalled();
    },
  );

  test.each([
    { flags: { dataset: "errors" }, name: "errors" },
    { flags: { dataset: "replays" }, name: "replays" },
    { flags: { dataset: "logs" }, name: "logs" },
    { flags: { metric: "llm.token_usage" }, name: "metrics" },
  ])(
    "sentry explore rejects cross event queries on $name",
    async ({ flags }) => {
      const { context } = createContext();

      await expect(
        func.call(
          context,
          { ...DEFAULT_FLAGS, ...flags, "cross-query": ["spans:span.op:db"] },
          "test-org/",
        ),
      ).rejects.toThrow(/--cross-query works with sentry span explore/);
      expect(queryEventsSpy).not.toHaveBeenCalled();
      expect(listReplaysSpy).not.toHaveBeenCalled();
    },
  );

  test("span explore rejects --dataset", async () => {
    const result = await runNounArgs("span", spanExploreCommand, [
      "test-org/",
      "--dataset",
      "logs",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(queryEventsSpy).not.toHaveBeenCalled();
  });

  test.each([
    { flags: { dataset: "spans" }, command: "sentry span explore" },
    { flags: { dataset: "errors" }, command: "sentry event explore" },
    {
      flags: { dataset: "spans", metric: "llm.token_usage" },
      command: "sentry metric explore",
    },
    {
      flags: { dataset: "transactions" },
      command: "sentry span explore -q is_transaction:true",
    },
    {
      flags: { dataset: "logs", environment: ["production,us east"] },
      command: `sentry log explore -q 'environment:[production,"us east"]'`,
    },
  ])(
    "sentry explore names $command in a warning and runs it",
    async ({ flags, command }) => {
      // The logger writes warnings to process.stderr
      const stderrSpy = vi.spyOn(process.stderr, "write");
      try {
        const { context } = createContext();

        await func.call(context, { ...DEFAULT_FLAGS, ...flags }, "test-org/");

        const output = stderrSpy.mock.calls.map((c) => String(c[0])).join("");
        expect(output).toContain(
          `sentry explore is now ${command}. Running it.`,
        );
      } finally {
        stderrSpy.mockRestore();
      }
    },
  );
});
