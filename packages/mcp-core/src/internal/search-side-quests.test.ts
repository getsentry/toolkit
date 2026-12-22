import { getActiveSpan, metrics } from "@sentry/core";
import { describe, expect, it, vi } from "vitest";
import { UsageByOutcomeSchema } from "../api-client/schema";
import {
  SEARCH_SIDE_QUEST_IDS,
  buildNotStoredSideQuests,
  buildSearchSideQuests,
  isHeldOut,
} from "./search-side-quests";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return {
    ...actual,
    getActiveSpan: vi.fn(),
    metrics: { ...actual.metrics, count: vi.fn() },
  };
});

const session = { experimentalMode: false };

type Flags = { hasLogs?: boolean; firstTransactionEvent?: boolean };

function makeProject(
  slug: string,
  platform: string | null,
  flags: Flags = { hasLogs: false, firstTransactionEvent: false },
) {
  return { id: slug, slug, name: slug, platform, ...flags };
}

const SHOWN_ORG = "my-org";
const HELD_OUT_ORG = "acme";

async function build(
  dataset: "logs" | "spans",
  platform: string | null,
  flags?: Flags,
) {
  const { sideQuests } = await buildSearchSideQuests(
    {
      dataset,
      projects: [makeProject("app", platform, flags)],
      hasMore: false,
    },
    SHOWN_ORG,
    session,
  );
  return sideQuests;
}

const SENT = { hasLogs: true, firstTransactionEvent: true };

async function buildAll(
  projects: ReturnType<typeof makeProject>[],
  hasMore = false,
) {
  const { sideQuests } = await buildSearchSideQuests(
    { dataset: "logs", projects, hasMore },
    SHOWN_ORG,
    session,
  );
  return sideQuests;
}

describe("buildSearchSideQuests", () => {
  it("uses unique snake_case ids, which analytics depend on", () => {
    const ids = Object.values(SEARCH_SIDE_QUEST_IDS);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
    }
  });

  it("gives the SDK's logs step and docs", async () => {
    expect(await build("logs", "python-django")).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/python/logs/",
          "id": "logs_never_sent",
          "tip": "This project has never sent logs to Sentry, so no log search can match. Tell the user, and offer to send the app's logs to Sentry. Add \`LoggingIntegration()\` to \`integrations\` in \`sentry_sdk.init\` to send what the app logs (SDK 2.x: set \`enable_logs=True\` instead). Sentry links logs to errors, and logs have their own included quota.",
        },
      ]
    `);
    expect(await build("logs", "php-laravel")).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/php/guides/laravel/logs/",
          "id": "logs_never_sent",
          "tip": "This project has never sent logs to Sentry, so no log search can match. Tell the user, and offer to send the app's logs to Sentry. Add \`sentry_logs\` to \`LOG_STACK\` to send what the app logs with \`Log\` (\`sentry/sentry\` versions before 4.31 also need \`SENTRY_ENABLE_LOGS=true\`). Sentry links logs to errors, and logs have their own included quota.",
        },
      ]
    `);
  });

  it("gives the SDK's tracing step and docs", async () => {
    expect(await build("spans", "javascript-react")).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/javascript/guides/react/tracing/",
          "id": "spans_never_sent",
          "tip": "This project has never sent spans to Sentry, so no trace search can match. Tell the user, and offer to turn on tracing. Add \`Sentry.browserTracingIntegration()\` and set \`tracesSampleRate\` in \`Sentry.init\`. Sentry links traces to errors, and tracing has its own included quota.",
        },
      ]
    `);
  });

  it("offers without a step when the platform has none", async () => {
    expect(await build("logs", "go-gin")).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/go/logs/",
          "id": "logs_never_sent",
          "tip": "This project has never sent logs to Sentry, so no log search can match. Tell the user, and offer to send the app's logs to Sentry. Sentry links logs to errors, and logs have their own included quota.",
        },
      ]
    `);
    expect(await build("logs", null)).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/product/logs/getting-started/",
          "id": "logs_never_sent",
          "tip": "This project has never sent logs to Sentry, so no log search can match. Tell the user, and offer to send the app's logs to Sentry. Sentry links logs to errors, and logs have their own included quota.",
        },
      ]
    `);
  });

  it.each([
    ["spans", "javascript-nuxt", "tracesSampleRate"],
    ["logs", "node-cloudflare-workers", "Sentry.init"],
    ["spans", "node-awslambda", "Sentry.init"],
    ["logs", "php-symfony", "LOG_STACK"],
  ] as const)(
    "does not give %s on %s a step for another SDK",
    async (dataset, platform, step) => {
      const [quest] = (await build(dataset, platform)) ?? [];
      expect(quest?.docs).toBeDefined();
      expect(quest?.tip).not.toContain(step);
    },
  );

  it.each([
    ["logs", { hasLogs: true, firstTransactionEvent: false }],
    ["spans", { hasLogs: false, firstTransactionEvent: true }],
    ["logs", {}],
    ["spans", {}],
  ] as const)(
    "returns nothing for %s with flags %j",
    async (dataset, flags) => {
      expect(await build(dataset, "python", flags)).toBeUndefined();
    },
  );

  it("names the projects that never sent logs when others do", async () => {
    expect(
      await buildAll([
        makeProject("api", "node-express"),
        makeProject("billing", "python", SENT),
        makeProject("cli", null),
      ]),
    ).toMatchInlineSnapshot(`
      [
        {
          "details": [
            "\`api\`: https://docs.sentry.io/platforms/javascript/guides/node/logs/",
            "\`cli\`",
          ],
          "docs": "https://docs.sentry.io/product/logs/getting-started/",
          "id": "logs_missing_in_projects",
          "tip": "These projects have never sent logs to Sentry, so this search can't cover them. If you're investigating one of them, tell the user, and offer to send the app's logs to Sentry. Sentry links logs to errors, and logs have their own included quota.",
        },
      ]
    `);
  });

  it("says when no project sends logs", async () => {
    expect(
      await buildAll(
        ["a", "b", "c", "d"].map((slug) => makeProject(slug, "python")),
      ),
    ).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/product/logs/getting-started/",
          "id": "logs_never_sent",
          "tip": "No project in this organization has ever sent logs to Sentry, so no log search can match. Tell the user, and offer to send the app's logs to Sentry. Sentry links logs to errors, and logs have their own included quota.",
        },
      ]
    `);
  });

  it.each([
    [
      "there are too many to name",
      [
        makeProject("sent", "python", SENT),
        ...["a", "b", "c", "d"].map((slug) => makeProject(slug, "python")),
      ],
      false,
    ],
    ["there are more projects than it can see", [makeProject("a", null)], true],
  ])("returns nothing when %s", async (_, projects, hasMore) => {
    expect(await buildAll(projects, hasMore)).toBeUndefined();
  });

  it("returns nothing when every project sends logs or there are none", async () => {
    expect(await buildAll([makeProject("a", "python", SENT)])).toBeUndefined();
    expect(await buildAll([])).toBeUndefined();
  });

  it("holds the tip back for the control half, and records it", async () => {
    const setAttributes = vi.fn();
    vi.mocked(metrics.count).mockClear();
    vi.mocked(getActiveSpan).mockReturnValueOnce({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);

    expect(
      await buildSearchSideQuests(
        {
          dataset: "logs",
          projects: [makeProject("app", "python")],
          hasMore: false,
        },
        HELD_OUT_ORG,
        session,
      ),
    ).toEqual({ cannotMatch: false });
    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 1,
      "app.side_quests.shown": 0,
      "app.side_quest.logs_never_sent": "held_out",
      "app.side_quest.logs_never_sent.project_ids": "app",
    });
    expect(vi.mocked(metrics.count).mock.calls).toEqual([
      [
        "app.side_quest.held_out",
        1,
        {
          attributes: {
            "side_quest.id": "logs_never_sent",
            "side_quest.project_ids": "app",
          },
        },
      ],
    ]);
  });
});

describe("isHeldOut", () => {
  // These match the BigQuery formula in the isHeldOut docstring.
  it.each([
    ["acme", true],
    ["my-org", false],
    ["org-a", true],
    ["org-b", false],
    ["org-c", false],
    ["Acme", true],
  ])("keeps %s in its half", async (slug, heldOut) => {
    expect(await isHeldOut(slug)).toBe(heldOut);
  });
});

type Row = [outcome: string, reason: string | null, quantity: number];

describe("buildNotStoredSideQuests", () => {
  function buildNotStored(dataset: "logs" | "spans", ...rows: Row[]) {
    return buildNotStoredSideQuests(
      {
        dataset,
        organizationSlug: SHOWN_ORG,
        project: { ...makeProject("app", "python"), id: 4505 },
        usage: UsageByOutcomeSchema.parse({
          groups: rows.map(([outcome, reason, quantity]) => ({
            by: { outcome, reason },
            totals: { "sum(quantity)": quantity },
          })),
        }),
      },
      session,
    );
  }

  it("says when the organization's quota is used up", async () => {
    expect(
      await buildNotStored(
        "spans",
        ["filtered", "web-crawlers", 5],
        ["rate_limited", "span_usage_exceeded", 900],
        ["client_discard", "sample_rate", 5000],
      ),
    ).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/pricing/quotas/",
          "id": "spans_not_stored",
          "next": [
            {
              "args": {
                "dataset": "spans",
                "organizationSlug": "my-org",
                "projectSlug": "app",
                "statsPeriod": "24h",
              },
              "tool": "find_dropped_events",
            },
          ],
          "tip": "Sentry dropped all the spans this project sent in the last 24 hours because the organization used up its tracing quota, so no search can find spans from that time. Tell the user. Sentry keeps dropping new spans until the quota is raised or resets.",
        },
      ]
    `);
  });

  it.each([
    ["project_quota_log_byte_usage_exceeded", "the project used up its logs"],
    ["log_byte_usage_exceeded", "the organization used up its logs"],
    ["usage_exceeded", "the organization used up its logs"],
    ["key_quota", "for the reason `key_quota`"],
    ["none", "in the last 24 hours, so no search"],
  ])("explains drops for %s", async (reason, explanation) => {
    const [quest] =
      (await buildNotStored("logs", ["rate_limited", reason, 1])) ?? [];
    expect(quest?.tip).toContain(explanation);
  });

  it.each<[string, Row[]]>([
    ["nothing arrived", []],
    ["the SDK discarded everything", [["client_discard", "sample_rate", 9]]],
  ])("says when %s", async (_, rows) => {
    expect(await buildNotStored("logs", ...rows)).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/python/logs/",
          "id": "logs_not_stored",
          "tip": "This project has sent logs before, but Sentry received none in the last 24 hours. Tell the user. If they expect recent logs, check that the app is running and that its Sentry setup still sends logs.",
        },
      ]
    `);
  });

  it("tags the quest with its project", async () => {
    const setAttributes = vi.fn();
    vi.mocked(getActiveSpan).mockReturnValueOnce({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);

    await buildNotStored("logs");

    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 1,
      "app.side_quests.shown": 1,
      "app.side_quest.logs_not_stored": "shown",
      "app.side_quest.logs_not_stored.project_ids": "4505",
    });
  });

  it("returns nothing when any data was accepted", async () => {
    expect(
      await buildNotStored(
        "spans",
        ["accepted", null, 1],
        ["rate_limited", "span_usage_exceeded", 900],
      ),
    ).toBeUndefined();
  });
});
