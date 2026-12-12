import { describe, expect, it } from "vitest";
import { getServerContext } from "../../test-setup";
import {
  createFakeLocalTelemetry,
  getLocalServerContext,
} from "../../test-utils/local-telemetry";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import listLocalSessions from "./list-local-sessions.js";

describe("list_local_sessions", () => {
  it("lists sessions newest first with closed ones marked closed", async () => {
    const result = await listLocalSessions.handler({}, getLocalServerContext());

    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).toMatchInlineSnapshot(`
      {
        "sessions": [
          {
            "createdAt": "2026-12-08T18:00:00.000Z",
            "cwd": "/home/dev/web",
            "id": "4f2c9a1e",
            "label": "web",
            "lastActivityAt": "2026-12-08T18:05:00.000Z",
            "state": "open",
          },
          {
            "createdAt": "2026-12-08T16:00:00.000Z",
            "cwd": "/home/dev/web",
            "expiresAt": "2026-12-08T19:30:00.000Z",
            "id": "9b7d3c2a",
            "label": "web",
            "lastActivityAt": "2026-12-08T16:30:00.000Z",
            "state": "closed",
          },
        ],
      }
    `);
  });

  it("returns no sessions when no daemon runs", async () => {
    const result = await listLocalSessions.handler(
      {},
      getLocalServerContext(
        createFakeLocalTelemetry({ listSessions: async () => [] }),
      ),
    );

    expect(getStructuredContent(result)).toEqual({ sessions: [] });
  });

  it("fails when the server has no Sentry Local reader", async () => {
    await expect(
      listLocalSessions.handler({}, getServerContext({ distribution: "cli" })),
    ).rejects.toThrow("Sentry Local telemetry is not available");
  });
});
