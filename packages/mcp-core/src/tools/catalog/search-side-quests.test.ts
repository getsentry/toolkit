import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, delay, http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getServerContext } from "../../test-setup.js";
import { getStructuredContent } from "../../test-utils/structured-content.js";
import { createMemoryTipHistory } from "../../test-utils/tip-history";
import type { TraceItemSearchStructuredContent } from "../support/search-events/structured";
import { logIssue } from "../../telem/logging";
import searchLogs, { searchLogsOutputSchema } from "./search-logs";
import searchTraces, { searchTracesOutputSchema } from "./search-traces";

const { suggestSearchEventsFix } = vi.hoisted(() => ({
  suggestSearchEventsFix: vi.fn(async () => "Try another query."),
}));

vi.mock("../support/search-events/agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../support/search-events/agent")>()),
  suggestSearchEventsFix,
}));

vi.mock("../../telem/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../telem/logging")>()),
  logIssue: vi.fn(),
}));

const API = "https://sentry.io/api/0";
const SELF_HOSTED_API = "https://sentry.example.com/api/0";

const params = {
  organizationSlug: "test-org",
  projectSlug: "app" as string | null,
  regionUrl: null,
  query: "severity:error",
  limit: 10,
};

function mockSentry(
  data: Record<string, unknown>[],
  flags = { hasLogs: false, firstTransactionEvent: false },
  api = API,
) {
  mswServer.use(
    http.get(`${api}/organizations/test-org/events/validate/`, () =>
      HttpResponse.json({
        valid: true,
        projects: [],
        dataset: [],
        environment: [],
        field: [],
        query: { valid: true, error: null, fields: [] },
        orderby: [],
      }),
    ),
    http.get(`${api}/projects/test-org/app/`, () =>
      HttpResponse.json({
        id: "1",
        slug: "app",
        name: "app",
        platform: "node-express",
        ...flags,
      }),
    ),
    http.get(`${api}/organizations/test-org/events/`, () =>
      HttpResponse.json({ data }),
    ),
  );
}

function mockUsage(
  ...rows: [outcome: string, reason: string | null, quantity: number][]
) {
  const requests: URLSearchParams[] = [];
  mswServer.use(
    ...[API, SELF_HOSTED_API].map((api) =>
      http.get(`${api}/organizations/test-org/stats_v2/`, ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return HttpResponse.json({
          start: "2026-01-01T00:00:00Z",
          end: "2026-01-02T00:00:00Z",
          groups: rows.map(([outcome, reason, quantity]) => ({
            by: { outcome, reason },
            totals: { "sum(quantity)": quantity },
          })),
        });
      }),
    ),
  );
  return requests;
}

async function runLogs(
  overrides: Record<string, unknown> = {},
  tipHistory = createMemoryTipHistory().history,
) {
  const content = getStructuredContent<TraceItemSearchStructuredContent>(
    await searchLogs.handler(
      { ...params, ...overrides },
      { ...getServerContext(), tipHistory },
    ),
  );
  expect(searchLogsOutputSchema.parse(content)).toEqual(content);
  return content;
}

beforeEach(() => {
  suggestSearchEventsFix.mockClear();
  vi.mocked(logIssue).mockClear();
});

describe("searches of data the project has never sent", () => {
  it("offers logs instead of suggesting another query", async () => {
    mockSentry([]);
    const { notes, sideQuests } = await runLogs();
    expect(notes).toEqual(["No results found."]);
    expect(sideQuests?.map(({ id }) => id)).toEqual(["logs_never_sent"]);
    expect(suggestSearchEventsFix).not.toHaveBeenCalled();
  });

  it("doesn't suggest rewriting a plain-text query", async () => {
    mockSentry([]);
    const { notes } = await runLogs({ query: "error timeout" });
    expect(notes).toEqual(["No results found."]);
  });

  it("offers tracing from search_traces", async () => {
    mockSentry([]);
    const content = getStructuredContent<TraceItemSearchStructuredContent>(
      await searchTraces.handler(params, getServerContext()),
    );
    expect(searchTracesOutputSchema.parse(content)).toEqual(content);
    expect(content.sideQuests?.map(({ id }) => id)).toEqual([
      "spans_never_sent",
    ]);
  });

  it("offers logs when a count is zero", async () => {
    mockSentry([{ "count()": 0 }]);
    const { sideQuests } = await runLogs({ fields: ["count()"] });
    expect(sideQuests).toHaveLength(1);
  });

  it("offers logs when every time series bucket is zero", async () => {
    mockSentry([]);
    mswServer.use(
      http.get(`${API}/organizations/test-org/events-timeseries/`, () =>
        HttpResponse.json({
          timeSeries: [
            {
              yAxis: "count()",
              values: [
                { timestamp: 1736935200000, value: 0, incomplete: false },
              ],
              meta: {
                interval: 3600000,
                valueType: "integer",
                valueUnit: null,
              },
            },
          ],
        }),
      ),
    );
    const { sideQuests } = await runLogs({
      timeSeries: { axes: [{ yAxis: "count()" }] },
    });
    expect(sideQuests).toHaveLength(1);
  });

  it("answers the control half as if there were no tip", async () => {
    vi.spyOn(crypto.subtle, "digest").mockResolvedValueOnce(
      new Uint8Array([1]).buffer,
    );
    mockSentry([]);
    const { notes, sideQuests } = await runLogs();
    expect(sideQuests).toBeUndefined();
    expect(notes.join(" ")).toContain("Try another query.");
  });

  it("keeps the query suggestion when logs are arriving", async () => {
    mockSentry([], { hasLogs: true, firstTransactionEvent: false });
    mockUsage(["accepted", null, 3]);
    const { notes, sideQuests } = await runLogs();
    expect(sideQuests).toBeUndefined();
    expect(notes.join(" ")).toContain("Try another query.");
  });

  it.each([
    ["rows", [{ id: "a", message: "hi" }], {}],
    ["a count", [{ "count()": 3 }], { fields: ["count()"] }],
    [
      "groups with a zero count",
      [{ severity: "info", "count()": 0 }],
      { fields: ["severity", "count()"] },
    ],
  ])("trusts %s over a stale flag", async (_, data, overrides) => {
    mockSentry(data);
    expect((await runLogs(overrides)).sideQuests).toBeUndefined();
  });

  function mockProjects(...projects: { slug: string; hasLogs: boolean }[]) {
    mswServer.use(
      http.get(`${API}/organizations/test-org/projects/`, () =>
        HttpResponse.json(
          projects.map((project) => ({
            id: project.slug,
            name: project.slug,
            platform: "python",
            ...project,
          })),
        ),
      ),
    );
  }

  it("gives the setup step when the organization's only project sends none", async () => {
    mockSentry([]);
    mockProjects({ slug: "app", hasLogs: false });
    const { notes, sideQuests } = await runLogs({ projectSlug: null });
    expect(notes).toEqual(["No results found."]);
    expect(sideQuests?.[0]?.tip).toContain("LoggingIntegration()");
  });

  it("names the projects without logs and keeps the query suggestion", async () => {
    mockSentry([]);
    mockProjects(
      { slug: "app", hasLogs: false },
      { slug: "billing", hasLogs: true },
    );
    const { notes, sideQuests } = await runLogs({ projectSlug: null });
    expect(sideQuests?.[0]?.details).toEqual([
      "`app`: https://docs.sentry.io/platforms/python/logs/",
    ]);
    expect(notes.join(" ")).toContain("Try another query.");
  });

  it.each([
    ["is denied", () => HttpResponse.json({}, { status: 403 }), 0],
    ["is malformed", () => HttpResponse.json([{ id: "1" }]), 1],
  ])(
    "returns the results when the project list %s",
    async (_, respond, reported) => {
      mockSentry([]);
      mswServer.use(
        http.get(`${API}/organizations/test-org/projects/`, respond),
      );
      const { results, sideQuests } = await runLogs({ projectSlug: null });
      expect(results).toEqual([]);
      expect(sideQuests).toBeUndefined();
      expect(logIssue).toHaveBeenCalledTimes(reported);
    },
  );

  it("stops waiting for a slow project list", async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
    mockSentry([]);
    mswServer.use(
      http.get(`${API}/organizations/test-org/projects/`, async () => {
        timeout.abort();
        await delay("infinite");
      }),
    );
    const { results, sideQuests } = await runLogs({ projectSlug: null });
    expect(results).toEqual([]);
    expect(sideQuests).toBeUndefined();
    expect(logIssue).not.toHaveBeenCalled();
  });
});

describe("searches of data that stopped arriving", () => {
  const SENT_BEFORE = { hasLogs: true, firstTransactionEvent: true };
  const QUOTA = ["rate_limited", "log_byte_usage_exceeded", 9] as const;

  it("explains an empty search, and keeps the suggestion for older data", async () => {
    mockSentry([], SENT_BEFORE);
    const requests = mockUsage([...QUOTA]);
    const { notes, sideQuests } = await runLogs();
    expect(sideQuests?.map(({ id }) => id)).toEqual(["logs_not_stored"]);
    expect(notes.join(" ")).toContain("Try another query.");
    expect(requests.map(String)).toEqual([
      "project=1&category=log_item&field=sum%28quantity%29&statsPeriod=24h&interval=1h&groupBy=outcome&groupBy=reason",
    ]);
  });

  it("tells the same user once a day", async () => {
    mockSentry([], SENT_BEFORE);
    mockUsage([...QUOTA]);
    const { history } = createMemoryTipHistory();
    await runLogs({}, history);
    const { notes, sideQuests } = await runLogs({}, history);
    expect(sideQuests).toBeUndefined();
    expect(notes.join(" ")).toContain("Try another query.");
  });

  it("still doesn't suggest another query for that time once the tip is hidden", async () => {
    mockSentry([], SENT_BEFORE);
    mockUsage([...QUOTA]);
    const { history } = createMemoryTipHistory();
    await runLogs({ period: "6h" }, history);
    const { notes, sideQuests } = await runLogs({ period: "6h" }, history);
    expect(sideQuests).toBeUndefined();
    expect(notes).toEqual(["No results found."]);
    expect(suggestSearchEventsFix).not.toHaveBeenCalled();
  });

  it("doesn't suggest another query when the search only covers that time", async () => {
    mockSentry([], SENT_BEFORE);
    mockUsage();
    const { notes, sideQuests } = await runLogs({ period: "6h" });
    expect(sideQuests?.map(({ id }) => id)).toEqual(["logs_not_stored"]);
    expect(notes).toEqual(["No results found."]);
  });

  it.each([
    ["the search found something", [{ id: "a", message: "hi" }], {}],
    [
      "the search has absolute bounds",
      [],
      {
        query: "timestamp:>=2026-01-01T00:00:00 timestamp:<2026-01-02T00:00:00",
      },
    ],
  ])("doesn't ask for usage when %s", async (_, data, overrides) => {
    mockSentry(data, SENT_BEFORE);
    const requests = mockUsage([...QUOTA]);
    expect((await runLogs(overrides)).sideQuests).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("doesn't tell a held-out organization that nothing arrived", async () => {
    vi.spyOn(crypto.subtle, "digest").mockResolvedValueOnce(
      new Uint8Array([1]).buffer,
    );
    mockSentry([]);
    const requests = mockUsage();
    expect((await runLogs()).sideQuests).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("doesn't ask self-hosted Sentry for usage", async () => {
    mockSentry([], SENT_BEFORE, SELF_HOSTED_API);
    const requests = mockUsage();
    const content = getStructuredContent<TraceItemSearchStructuredContent>(
      await searchLogs.handler(params, {
        ...getServerContext(),
        sentryHost: "sentry.example.com",
      }),
    );
    expect(content.sideQuests).toBeUndefined();
    expect(content.notes.join(" ")).toContain("Try another query.");
    expect(requests).toEqual([]);
  });

  it("returns the results when the usage request is denied", async () => {
    mockSentry([], SENT_BEFORE);
    mswServer.use(
      http.get(`${API}/organizations/test-org/stats_v2/`, () =>
        HttpResponse.json({}, { status: 403 }),
      ),
    );
    const { results, sideQuests } = await runLogs();
    expect(results).toEqual([]);
    expect(sideQuests).toBeUndefined();
    expect(logIssue).not.toHaveBeenCalled();
  });
});
