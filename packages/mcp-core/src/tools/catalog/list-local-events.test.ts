import { describe, expect, it } from "vitest";
import {
  createFakeLocalTelemetry,
  getLocalServerContext,
} from "../../test-utils/local-telemetry";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import listLocalEvents from "./list-local-events.js";

describe("list_local_events", () => {
  it("reads the newest open session when none is named", async () => {
    const result = await listLocalEvents.handler(
      { limit: 50 },
      getLocalServerContext(),
    );

    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).toMatchInlineSnapshot(`
      {
        "events": [
          {
            "count": 3,
            "eventId": "env-2",
            "itemTypes": [
              "log",
            ],
            "level": "info",
            "receivedAt": "2026-12-08T18:04:01.000Z",
            "title": "GET /api/users 500",
            "type": "log",
          },
          {
            "eventId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
            "itemTypes": [
              "event",
            ],
            "level": "error",
            "receivedAt": "2026-12-08T18:04:00.120Z",
            "timestamp": "2026-12-08T18:04:00.000Z",
            "title": "TypeError: Cannot read properties of undefined (reading 'id')",
            "traceId": "0123456789abcdef0123456789abcdef",
            "type": "error",
          },
        ],
        "session": "4f2c9a1e",
        "total": 2,
      }
    `);
  });

  it("filters by type and counts matches before the limit", async () => {
    const result = await listLocalEvents.handler(
      { session: "web", type: "error", limit: 1 },
      getLocalServerContext(),
    );

    const content = getStructuredContent<{
      session: string;
      events: { eventId: string }[];
      total: number;
    }>(result);
    expect(content.session).toBe("web");
    expect(content.events.map(({ eventId }) => eventId)).toEqual([
      "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    ]);
    expect(content.total).toBe(1);
  });

  it("names the capture command when there are no sessions", async () => {
    await expect(
      listLocalEvents.handler(
        { limit: 50 },
        getLocalServerContext(
          createFakeLocalTelemetry({ listSessions: async () => [] }),
        ),
      ),
    ).rejects.toThrow(
      "No Sentry Local sessions exist. Capture an app's telemetry with `sentry local run -- <command>`",
    );
  });

  it("reports a session that does not exist", async () => {
    await expect(
      listLocalEvents.handler(
        { session: "api", limit: 50 },
        getLocalServerContext(),
      ),
    ).rejects.toThrow('Sentry Local session "api" was not found');
  });
});
