import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import findDroppedEvents, {
  findDroppedEventsOutputSchema,
} from "./find-dropped-events.js";

const context = {
  constraints: {
    organizationSlug: null,
  },
  accessToken: "access-token",
  userId: "1",
};

const DROPPED_EVENTS_RESPONSE = {
  meta: {
    dataset: "spans",
    start: 1_700_000_000_000,
    end: 1_700_003_600_000,
    interval: 3_600_000,
  },
  droppedEvents: [
    {
      type: "system",
      category: "span",
      outcome: "rate_limited",
      reason: "key_quota",
      start: 1_700_000_000_000,
      end: 1_700_003_600_000,
      count: 400,
      tags: ["unintentional"],
    },
  ],
  acceptedEvents: [
    {
      type: "system",
      category: "span",
      outcome: "accepted",
      reason: "accepted",
      start: 1_700_000_000_000,
      end: 1_700_003_600_000,
      count: 1000,
      tags: [],
    },
  ],
};

describe("find_dropped_events", () => {
  afterEach(() => {
    mswServer.resetHandlers();
  });

  it("returns dropped and accepted buckets for an org", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/events-dropped/",
        () => HttpResponse.json(DROPPED_EVENTS_RESPONSE),
      ),
    );

    const result = await findDroppedEvents.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dataset: "spans",
        projectSlug: null,
        statsPeriod: "24h",
        start: null,
        end: null,
        interval: null,
        outcome: null,
        reason: null,
      },
      context,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(findDroppedEvents.outputSchema).toBe(findDroppedEventsOutputSchema);
    expect(findDroppedEventsOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "acceptedEvents": [
          {
            "category": "span",
            "count": 1000,
            "end": 1700003600000,
            "outcome": "accepted",
            "reason": "accepted",
            "start": 1700000000000,
            "tags": [],
          },
        ],
        "dataset": "spans",
        "droppedEvents": [
          {
            "category": "span",
            "count": 400,
            "end": 1700003600000,
            "outcome": "rate_limited",
            "reason": "key_quota",
            "start": 1700000000000,
            "tags": [
              "unintentional",
            ],
          },
        ],
        "interval": 3600000,
        "notes": [],
      }
    `);
  });

  it("forwards the errors dataset and outcome/reason filters to the API", async () => {
    let captured: URLSearchParams | undefined;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/events-dropped/",
        ({ request }) => {
          captured = new URL(request.url).searchParams;
          return HttpResponse.json(DROPPED_EVENTS_RESPONSE);
        },
      ),
    );

    await findDroppedEvents.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dataset: "errors",
        projectSlug: null,
        statsPeriod: "24h",
        start: null,
        end: null,
        interval: null,
        outcome: "rate_limited",
        reason: "spike_protection",
      },
      context,
    );

    expect(captured?.get("dataset")).toBe("errors");
    expect(captured?.get("outcome")).toBe("rate_limited");
    expect(captured?.get("reason")).toBe("spike_protection");
  });

  describe("interval", () => {
    const inputSchema = z.object(findDroppedEvents.inputSchema);
    const baseParams = {
      organizationSlug: "sentry-mcp-evals",
      dataset: "spans",
    };

    // Production calls sent interval equal to statsPeriod, and Sentry answered
    // "The interval has to be less than one day." for every one of them.
    it.each([
      ["7d", "7d"],
      ["30d", "30d"],
      ["7d", "30d"],
      ["1w", "90d"],
    ])(
      "rejects interval=%s with statsPeriod=%s before calling Sentry",
      (interval, statsPeriod) => {
        const result = inputSchema.safeParse({
          ...baseParams,
          statsPeriod,
          interval,
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toMatchObject([
          {
            path: ["interval"],
            message:
              "Must be at most '1d' and divide one day evenly, e.g. '1h', '6h', or '1d', with the range split into at most 1000 buckets. For a total over a longer range, use '1d' and sum the buckets, or omit interval to let Sentry pick.",
          },
        ]);
      },
    );

    // A one-hour range keeps every case within Sentry's bucket-count limits,
    // so only the interval rules decide whether Sentry accepts it.
    it.each(["23h", "30s"])(
      "rejects interval=%s, which Sentry's Outcomes query also refuses",
      (interval) => {
        expect(
          inputSchema.safeParse({ ...baseParams, statsPeriod: "1h", interval })
            .success,
        ).toBe(false);
      },
    );

    it.each(["1d", "24h", "6h", "1h", "5m", "1m"])(
      "accepts interval=%s",
      (interval) => {
        expect(
          inputSchema.safeParse({ ...baseParams, statsPeriod: "1h", interval })
            .data?.interval,
        ).toBe(interval);
      },
    );

    it("lets Sentry pick when interval is omitted", () => {
      expect(
        inputSchema.safeParse({ ...baseParams, statsPeriod: "30d" }).data
          ?.interval,
      ).toBeNull();
    });
  });

  describe("interval alignment note", () => {
    const baseCall = {
      organizationSlug: "sentry-mcp-evals",
      regionUrl: null,
      dataset: "spans" as const,
      projectSlug: null,
      statsPeriod: null,
      outcome: null,
      reason: null,
    };

    function mockInterval(intervalMs: number) {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/events-dropped/",
          () =>
            HttpResponse.json({
              ...DROPPED_EVENTS_RESPONSE,
              meta: {
                ...DROPPED_EVENTS_RESPONSE.meta,
                interval: intervalMs,
              },
            }),
        ),
      );
    }

    it("notes the aligned UTC range and suggests 1h when start/end do not align to 1d", async () => {
      mockInterval(86_400_000);

      const result = await findDroppedEvents.handler(
        {
          ...baseCall,
          start: "2026-11-10T18:01:00Z",
          end: "2026-11-11T06:01:00Z",
          interval: "1d",
        },
        context,
      );

      const structured = getStructuredContent(result);
      expect(structured.notes).toEqual([
        "Buckets snap to whole UTC intervals, so the edge buckets cover 2026-11-10T00:00:00.000Z to 2026-11-12T00:00:00.000Z instead of the requested window; summing buckets counts whole intervals at the edges. Use a finer interval (for example '1h') for a tighter window.",
      ]);
    });

    it("suggests 1m when start/end do not align to 1h", async () => {
      mockInterval(3_600_000);

      const result = await findDroppedEvents.handler(
        {
          ...baseCall,
          start: "2026-11-10T18:15:00Z",
          end: "2026-11-10T19:45:00Z",
          interval: "1h",
        },
        context,
      );

      const structured = getStructuredContent(result);
      expect(structured.notes).toEqual([
        "Buckets snap to whole UTC intervals, so the edge buckets cover 2026-11-10T18:00:00.000Z to 2026-11-10T20:00:00.000Z instead of the requested window; summing buckets counts whole intervals at the edges. Use a finer interval (for example '1m') for a tighter window.",
      ]);
    });

    it("omits the finer-interval suggestion at the 1m minimum", async () => {
      mockInterval(60_000);

      const result = await findDroppedEvents.handler(
        {
          ...baseCall,
          start: "2026-11-10T18:01:30Z",
          end: "2026-11-10T18:05:10Z",
          interval: "1m",
        },
        context,
      );

      const structured = getStructuredContent(result);
      expect(structured.notes).toEqual([
        "Buckets snap to whole UTC intervals, so the edge buckets cover 2026-11-10T18:01:00.000Z to 2026-11-10T18:06:00.000Z instead of the requested window; summing buckets counts whole intervals at the edges.",
      ]);
    });

    it("returns no alignment note when start and end already fall on UTC boundaries", async () => {
      mockInterval(86_400_000);

      const result = await findDroppedEvents.handler(
        {
          ...baseCall,
          start: "2026-11-10T00:00:00Z",
          end: "2026-11-12T00:00:00Z",
          interval: "1d",
        },
        context,
      );

      expect(getStructuredContent(result).notes).toEqual([]);
    });

    it("respects timezone offsets when checking UTC alignment", async () => {
      mockInterval(86_400_000);

      const result = await findDroppedEvents.handler(
        {
          ...baseCall,
          start: "2026-11-10T02:00:00+02:00",
          end: "2026-11-12T02:00:00+02:00",
          interval: "1d",
        },
        context,
      );

      expect(getStructuredContent(result).notes).toEqual([]);
    });
  });
});
