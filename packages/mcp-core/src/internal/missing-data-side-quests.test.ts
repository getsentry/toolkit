import { describe, expect, it } from "vitest";
import { UsageByOutcomeSchema } from "../api-client/schema";
import {
  MISSING_DATA_SIDE_QUEST_IDS,
  buildMissingDataSideQuests,
} from "./missing-data-side-quests";

const session = { experimentalMode: false };

function build(
  dataset: "logs" | "spans",
  ...rows: [outcome: string, reason: string | null, quantity: number][]
) {
  return buildMissingDataSideQuests(
    {
      dataset,
      organizationSlug: "my-org",
      project: { id: "1", slug: "app", name: "app", platform: "python" },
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

describe("buildMissingDataSideQuests", () => {
  it("uses unique snake_case ids, which analytics depend on", () => {
    const ids = Object.values(MISSING_DATA_SIDE_QUEST_IDS).flatMap((group) =>
      Object.values(group),
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
    }
  });

  it("says when the organization's quota is used up", () => {
    expect(
      build(
        "spans",
        ["filtered", "web-crawlers", 5],
        ["rate_limited", "span_usage_exceeded", 900],
        ["client_discard", "sample_rate", 5000],
      ),
    ).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/pricing/quotas/",
          "id": "spans_dropped",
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
  ])("explains drops for %s", (reason, explanation) => {
    const [quest] = build("logs", ["rate_limited", reason, 1]) ?? [];
    expect(quest?.id).toBe("logs_dropped");
    expect(quest?.tip).toContain(explanation);
  });

  it("leaves out a reason Sentry doesn't have", () => {
    expect(build("logs", ["invalid", "none", 1])?.[0]?.tip).toContain(
      "in the last 24 hours, so no search",
    );
  });

  it("says when nothing arrived", () => {
    expect(build("logs")).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/python/logs/",
          "id": "logs_not_arriving",
          "tip": "This project has sent logs before, but Sentry received none in the last 24 hours. Tell the user. If they expect recent logs, check that the app is running and that its Sentry setup still sends logs.",
        },
      ]
    `);
  });

  it("says when the SDK discarded the data", () => {
    expect(
      build("spans", ["client_discard", "sample_rate", 5000])?.[0]?.tip,
    ).toMatchInlineSnapshot(
      `"This project has sent spans before, but Sentry received none in the last 24 hours. The SDK discarded some before sending them, mostly for the reason \`sample_rate\`. Tell the user. If they expect recent spans, check that the app is running and that its Sentry setup still sends spans."`,
    );
  });

  it("returns nothing when any data was accepted", () => {
    expect(
      build(
        "spans",
        ["accepted", null, 1],
        ["rate_limited", "span_usage_exceeded", 900],
      ),
    ).toBeUndefined();
  });
});
