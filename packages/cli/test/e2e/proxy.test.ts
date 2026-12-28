/**
 * Proxy E2E Tests
 *
 * The CLI sends its API requests through the proxy that HTTP_PROXY names,
 * without NODE_USE_ENV_PROXY.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { createE2EContext, type E2EContext, runCli } from "../fixture.js";
import { cleanupTestDir, createTestConfigDir } from "../helpers.js";
import { createSentryMockServer, TEST_TOKEN } from "../mocks/routes.js";
import type { MockServer } from "../mocks/server.js";

let testConfigDir: string;
let mockServer: MockServer;
let ctx: E2EContext;
let proxy: http.Server;
let proxyUrl: string;
/** Hosts the proxy received requests for. */
const proxied: string[] = [];

beforeAll(async () => {
  mockServer = createSentryMockServer();
  await mockServer.start();
  // Depending on its version, undici forwards plain-HTTP requests to the
  // proxy or opens a CONNECT tunnel for them, so the proxy handles both. It
  // records the host each request names and always sends it to the mock.
  const mock = new URL(mockServer.url);
  proxy = http.createServer((req, res) => {
    const requested = new URL(req.url ?? "");
    proxied.push(requested.host);
    const upstream = http.request(
      {
        host: mock.hostname,
        port: mock.port,
        path: requested.pathname + requested.search,
        method: req.method,
        headers: req.headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  proxy.on("connect", (req, socket, head) => {
    proxied.push(req.url ?? "");
    const upstream = net.connect(Number(mock.port), mock.hostname, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

afterAll(() => {
  mockServer.stop();
  proxy.close();
});

beforeEach(async () => {
  proxied.length = 0;
  testConfigDir = await createTestConfigDir("e2e-proxy-");
  ctx = createE2EContext(testConfigDir, mockServer.url);
});

afterEach(async () => {
  await cleanupTestDir(testConfigDir);
});

// From source, the CLI runs on the test's Node, which may predate
// http.setGlobalProxyFromEnv (Node 24.14); the standalone binary has it.
const canProxy =
  Boolean(process.env["SENTRY_CLI_BINARY"]) || "setGlobalProxyFromEnv" in http;

describe.skipIf(!canProxy)("HTTP_PROXY", () => {
  test(
    "routes API requests through the proxy",
    { timeout: 15_000 },
    async () => {
      await ctx.setAuthToken(TEST_TOKEN);

      const result = await runCli(["org", "list", "--json"], {
        env: {
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
          SENTRY_CONFIG_DIR: testConfigDir,
          SENTRY_URL: mockServer.url,
          SENTRY_CLI_NO_TELEMETRY: "1",
          HTTP_PROXY: proxyUrl,
          NO_PROXY: "",
          no_proxy: "",
          NODE_USE_ENV_PROXY: "",
        },
      });

      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).length).toBeGreaterThan(0);
      expect(proxied).toContain(new URL(mockServer.url).host);
    },
  );
});
