import { describe, expect, it } from "vitest";
import {
  createFakeLocalTelemetry,
  getLocalServerContext,
} from "../../test-utils/local-telemetry";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import getLocalEvent from "./get-local-event.js";

describe("get_local_event", () => {
  it("returns the decoded items and omits long opaque data", async () => {
    const result = await getLocalEvent.handler(
      { eventId: "a1b2c3d4" },
      getLocalServerContext(),
    );

    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).toMatchInlineSnapshot(`
      {
        "event": {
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
        "items": [
          {
            "payload": {
              "event_id": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
              "exception": {
                "values": [
                  {
                    "stacktrace": {
                      "frames": [
                        {
                          "filename": "src/routes/users.ts",
                          "function": "getUser",
                          "in_app": true,
                          "lineno": 42,
                        },
                      ],
                    },
                    "type": "TypeError",
                    "value": "Cannot read properties of undefined (reading 'id')",
                  },
                ],
              },
              "level": "error",
            },
            "type": "event",
          },
          {
            "payload": {
              "dataOmitted": "5000 characters",
              "type": "attachment",
            },
            "type": "attachment",
          },
        ],
        "session": "4f2c9a1e",
      }
    `);
  });

  it("lists the matches of an ambiguous event ID prefix", async () => {
    await expect(
      getLocalEvent.handler(
        { session: "web", eventId: "a1b2c3d4" },
        getLocalServerContext(
          createFakeLocalTelemetry({
            getEvent: async () => ({
              status: "ambiguous",
              eventIds: ["a1b2c3d4aaaa", "a1b2c3d4bbbb"],
            }),
          }),
        ),
      ),
    ).rejects.toThrow(
      'Event ID "a1b2c3d4" matches more than one event in Sentry Local session "web": a1b2c3d4aaaa, a1b2c3d4bbbb.',
    );
  });

  it("tells a missing event from a missing session", async () => {
    await expect(
      getLocalEvent.handler(
        { session: "web", eventId: "ffffffff" },
        getLocalServerContext(),
      ),
    ).rejects.toThrow(
      'Event "ffffffff" was not found in Sentry Local session "web"',
    );
    await expect(
      getLocalEvent.handler(
        { session: "api", eventId: "a1b2c3d4" },
        getLocalServerContext(),
      ),
    ).rejects.toThrow('Sentry Local session "api" was not found');
  });
});
