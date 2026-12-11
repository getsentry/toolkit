import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { expect, it, vi } from "vitest";
import { buildServer } from "./server";
import type { ServerContext } from "./types";

vi.mock("@sentry/core/server", () => ({
  wrapMcpServerWithSentry: vi.fn((server) => server),
}));

const context: ServerContext = {
  accessToken: "test-token",
  constraints: { organizationSlug: null, projectSlug: null },
  sentryHost: "sentry.io",
};

async function sendInitialize(params: Record<string, unknown>) {
  const server = buildServer({ context });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const response = new Promise<JSONRPCMessage>((resolve) => {
    clientTransport.onmessage = (message) => resolve(message);
  });
  await server.connect(serverTransport);
  await clientTransport.start();
  await clientTransport.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params,
  });
  try {
    return await response;
  } finally {
    await clientTransport.close();
    await server.close();
  }
}

it("answers initialize requests with invalid params with -32602", async () => {
  const response = await sendInitialize({
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "fleet-runner" },
  });

  expect(response).toMatchObject({
    id: 1,
    error: {
      code: -32602,
      message: expect.stringContaining("Invalid params for initialize"),
    },
  });
});

it("still initializes valid clients", async () => {
  const response = await sendInitialize({
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });

  expect(response).toMatchObject({
    id: 1,
    result: { protocolVersion: "2025-06-18" },
  });
  expect(response).not.toHaveProperty("error");
});
