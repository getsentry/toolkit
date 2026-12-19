import {
  type JSONRPCMessage,
  McpServer,
  type Transport,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { issueFixture, mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../server";
import type { ServerContext } from "../types";
import { encodeCursor } from "./cursor";
import { registerEvents } from "./register";

const context: ServerContext = {
  accessToken: "test-token",
  sentryHost: "sentry.io",
  grantedSkills: new Set(["inspect"]),
  constraints: { organizationSlug: null, projectSlug: null },
};

const envelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "events-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {
    extensions: { "io.modelcontextprotocol/events": {} },
  },
};

type WireMessage = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown> & { _meta?: Record<string, unknown> };
  result?: unknown;
  error?: unknown;
};

/** An in-memory stdio wire: the test writes client messages and reads server ones. */
class FakeWire implements Transport {
  onmessage?: Transport["onmessage"];
  onclose?: () => void;
  onerror?: (error: Error) => void;
  readonly sent: JSONRPCMessage[] = [];
  private waiters: Array<() => void> = [];

  async start() {}
  async close() {
    this.onclose?.();
  }
  async send(message: JSONRPCMessage) {
    this.sent.push(message);
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  receive(message: Record<string, unknown>) {
    this.onmessage?.({ jsonrpc: "2.0", ...message } as JSONRPCMessage);
  }

  /** Resolves with the first sent message that matches, waiting up to 5s. */
  async next(
    predicate: (message: WireMessage) => boolean,
  ): Promise<WireMessage> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const found = this.sent.find((message) =>
        predicate(message as WireMessage),
      );
      if (found) return found as WireMessage;
      if (Date.now() > deadline) {
        throw new Error(
          `No matching message. Sent: ${JSON.stringify(this.sent)}`,
        );
      }
      // oxlint-disable-next-line no-await-in-loop -- waits for the next message before checking again
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }
}

const isResponse = (id: number) => (message: WireMessage) =>
  message.id === id && ("result" in message || "error" in message);

const isNotification =
  (method: string, subscriptionId: number) => (message: WireMessage) =>
    message.method === method &&
    message.params?._meta?.["io.modelcontextprotocol/subscriptionId"] ===
      subscriptionId;

let handles: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(handles.map((handle) => handle.close()));
  handles = [];
});

function serve(factory: () => McpServer) {
  const wire = new FakeWire();
  handles.push(serveStdio(factory, { transport: wire }));
  return wire;
}

function eventsServer(serverContext: ServerContext = context) {
  const server = new McpServer({ name: "events-test", version: "1" });
  registerEvents(server, serverContext, { checkIntervalMs: 20 });
  return server;
}

/** Records the bearer token of each issue search for `org`, answering 401 to `rejected`. */
function recordIssueSearches(org: string, rejected: string) {
  const tokens: string[] = [];
  mswServer.use(
    http.get(`*/api/0/organizations/${org}/issues/`, ({ request }) => {
      const token =
        request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
      tokens.push(token);
      return token === rejected
        ? HttpResponse.json({ detail: "Invalid token" }, { status: 401 })
        : HttpResponse.json([]);
    }),
  );
  return tokens;
}

const pollNow = (organizationSlug: string) => ({
  name: "feedback.created",
  arguments: { organizationSlug },
  cursor: encodeCursor({ watermark: new Date(), deliveredAtWatermark: [] }),
});

function request(
  wire: FakeWire,
  id: number,
  method: string,
  params: Record<string, unknown> = {},
) {
  wire.receive({ id, method, params: { ...params, _meta: envelope } });
}

function feedbackIssue(id: string, firstSeen: string) {
  return {
    ...issueFixture,
    id,
    shortId: `WEB-${id}`,
    firstSeen,
    permalink: `https://sentry.io/issues/${id}/`,
    issueCategory: "feedback",
    metadata: { value: `Feedback ${id}` },
  };
}

describe("MCP Events over stdio", () => {
  it("advertises the extension when the client negotiates 2026-07-28", async () => {
    const wire = serve(() => buildServer({ context, events: true, tools: {} }));
    request(wire, 1, "server/discover");
    const discover = await wire.next(isResponse(1));
    expect(discover.result).toMatchObject({
      supportedVersions: ["2026-07-28"],
      capabilities: {
        extensions: { "io.modelcontextprotocol/events": {} },
      },
    });

    request(wire, 2, "events/list");
    const list = (await wire.next(isResponse(2))).result as {
      events: Array<{ name: string }>;
    };
    expect(list.events.map((event) => event.name)).toEqual([
      "feedback.created",
      "issue.created",
    ]);
  });

  it("leaves the extension out unless asked", async () => {
    const wire = serve(() => buildServer({ context, tools: {} }));
    request(wire, 1, "server/discover");
    const discover = (await wire.next(isResponse(1))).result as {
      capabilities: Record<string, unknown>;
    };
    expect(discover.capabilities["extensions"]).toBeUndefined();
  });

  it("polls from now, then returns feedback after the cursor", async () => {
    const issues: unknown[] = [];
    mswServer.use(
      http.get("*/api/0/organizations/acme/issues/", () =>
        HttpResponse.json(issues),
      ),
    );
    const wire = serve(() => eventsServer());
    const args = { organizationSlug: "acme", release: "demo@1.0.0" };

    request(wire, 1, "events/poll", {
      name: "feedback.created",
      arguments: args,
      cursor: null,
    });
    const first = (await wire.next(isResponse(1))).result as {
      cursor: string;
      events: unknown[];
      nextPollMs: number;
    };
    expect(first).toMatchObject({
      events: [],
      truncated: false,
      hasMore: false,
      nextPollMs: 20,
    });

    issues.push(feedbackIssue("7", new Date(Date.now() + 1_000).toISOString()));
    request(wire, 2, "events/poll", {
      name: "feedback.created",
      arguments: args,
      cursor: first.cursor,
    });
    const second = (await wire.next(isResponse(2))).result as {
      events: Array<Record<string, unknown>>;
    };
    expect(second.events).toHaveLength(1);
    expect(second.events[0]).toMatchObject({
      eventId: "7",
      name: "feedback.created",
      data: { issueId: "7", message: "Feedback 7", release: "demo@1.0.0" },
    });
    expect(second.events[0]).not.toHaveProperty("cursor");
  });

  it("answers an unknown event type with NotFound", async () => {
    const wire = serve(() => eventsServer());
    request(wire, 1, "events/poll", { name: "nope", arguments: {} });
    expect((await wire.next(isResponse(1))).error).toMatchObject({
      code: -32023,
      data: { kind: "event" },
    });
  });

  it("answers invalid arguments with InvalidParams", async () => {
    const wire = serve(() => eventsServer());
    request(wire, 1, "events/poll", {
      name: "feedback.created",
      arguments: { release: "demo@1.0.0" },
    });
    expect((await wire.next(isResponse(1))).error).toMatchObject({
      code: -32602,
    });
  });

  it("maps a rejected token to Forbidden", async () => {
    mswServer.use(
      http.get("*/api/0/organizations/acme/issues/", () =>
        HttpResponse.json({ detail: "Invalid token" }, { status: 401 }),
      ),
    );
    const wire = serve(() => eventsServer());
    request(wire, 1, "events/poll", {
      name: "feedback.created",
      arguments: { organizationSlug: "acme" },
      cursor: encodeCursor({
        watermark: new Date(),
        deliveredAtWatermark: [],
      }),
    });
    expect((await wire.next(isResponse(1))).error).toMatchObject({
      code: -32024,
    });
  });

  it("uses the credential that tool calls for the organization use", async () => {
    const tokens = recordIssueSearches("other-org", "expired-token");
    let token = "expired-token";
    const wire = serve(() =>
      eventsServer({
        ...context,
        credentialRouter: {
          async resolve({ organizationSlug }) {
            return organizationSlug === "other-org"
              ? {
                  id: "other",
                  accessToken: token,
                  refresh: async () => {
                    token = "other-token";
                    return token;
                  },
                }
              : { id: "default", accessToken: "test-token" };
          },
          async list() {
            return [];
          },
        },
      }),
    );
    request(wire, 1, "events/poll", pollNow("other-org"));
    expect((await wire.next(isResponse(1))).result).toMatchObject({
      events: [],
    });
    expect(tokens).toEqual(["expired-token", "other-token"]);
  });

  it("refreshes the token after a 401 and checks again", async () => {
    const tokens = recordIssueSearches("acme", "test-token");
    const wire = serve(() =>
      eventsServer({
        ...context,
        onUpstreamUnauthorized: async () => "fresh-token",
      }),
    );
    request(wire, 1, "events/poll", pollNow("acme"));
    expect((await wire.next(isResponse(1))).result).toMatchObject({
      events: [],
    });
    request(wire, 2, "events/poll", pollNow("acme"));
    await wire.next(isResponse(2));
    expect(tokens).toEqual(["test-token", "fresh-token", "fresh-token"]);
  });

  it("pushes feedback on an events/stream until it is cancelled", async () => {
    const issues: unknown[] = [];
    mswServer.use(
      http.get("*/api/0/organizations/acme/issues/", () =>
        HttpResponse.json(issues),
      ),
    );
    const wire = serve(() => eventsServer());

    request(wire, 5, "events/stream", {
      name: "feedback.created",
      arguments: { organizationSlug: "acme" },
      cursor: null,
      heartbeatMs: 30_000,
    });
    const active = await wire.next(
      isNotification("notifications/events/active", 5),
    );
    expect(active.params).toMatchObject({
      truncated: false,
      heartbeatMs: 30_000,
    });

    issues.push(feedbackIssue("8", new Date(Date.now() + 1_000).toISOString()));
    const event = await wire.next(
      isNotification("notifications/events/event", 5),
    );
    expect(event.params).toMatchObject({
      eventId: "8",
      name: "feedback.created",
      data: { issueId: "8", message: "Feedback 8" },
    });
    expect(typeof event.params?.["cursor"]).toBe("string");

    wire.receive({
      method: "notifications/cancelled",
      params: { requestId: 5, _meta: envelope },
    });
    // After cancellation the server stops checking and sends nothing more.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const count = wire.sent.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(wire.sent.length).toBe(count);
    expect(
      wire.sent.some((message) => isResponse(5)(message as WireMessage)),
    ).toBe(false);
  });

  it("reports a failed check on the stream and keeps it open", async () => {
    let fail = false;
    mswServer.use(
      http.get("*/api/0/organizations/acme/issues/", () =>
        fail
          ? HttpResponse.json({ detail: "boom" }, { status: 500 })
          : HttpResponse.json([]),
      ),
    );
    const wire = serve(() => eventsServer());
    request(wire, 3, "events/stream", {
      name: "feedback.created",
      arguments: { organizationSlug: "acme" },
      cursor: null,
    });
    await wire.next(isNotification("notifications/events/active", 3));
    fail = true;
    const error = await wire.next(
      isNotification("notifications/events/error", 3),
    );
    expect(error.params).toMatchObject({
      error: { code: -32603, message: "UpstreamError" },
    });
    const terminated = isNotification("notifications/events/terminated", 3);
    expect(
      wire.sent.some((message) => terminated(message as WireMessage)),
    ).toBe(false);
  });
});
