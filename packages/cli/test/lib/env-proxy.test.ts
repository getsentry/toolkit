import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { withEnv } from "../../src/lib/env.js";
import { applyEnvProxy } from "../../src/lib/env-proxy.js";

let stderr: string;

beforeEach(() => {
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("applyEnvProxy", () => {
  test("does nothing without a proxy variable", () => {
    const setGlobalProxyFromEnv = vi.fn(() => () => undefined);

    const restore = withEnv({ NO_PROXY: "example.com" }, () =>
      applyEnvProxy({ setGlobalProxyFromEnv }),
    );

    expect(restore).toBeUndefined();
    expect(setGlobalProxyFromEnv).not.toHaveBeenCalled();
  });

  test.each(["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"])(
    "applies %s from the environment",
    (name) => {
      const env = { [name]: "http://proxy.example:3128" };
      const undo = () => undefined;
      const setGlobalProxyFromEnv = vi.fn(() => undo);

      const restore = withEnv(env, () =>
        applyEnvProxy({ setGlobalProxyFromEnv }),
      );

      expect(setGlobalProxyFromEnv).toHaveBeenCalledWith(env);
      expect(restore).toBe(undo);
      expect(stderr).toBe("");
    },
  );

  test("warns when the runtime cannot apply it", () => {
    withEnv({ HTTPS_PROXY: "http://proxy.example:3128" }, () =>
      applyEnvProxy({}),
    );

    expect(stderr).toContain("ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1");
  });

  test("does not warn when NODE_USE_ENV_PROXY is set", () => {
    withEnv(
      { HTTPS_PROXY: "http://proxy.example:3128", NODE_USE_ENV_PROXY: "1" },
      () => applyEnvProxy({}),
    );

    expect(stderr).toBe("");
  });

  test("warns and continues on an invalid proxy URL", () => {
    const restore = withEnv({ HTTP_PROXY: "http://bad host" }, () =>
      applyEnvProxy({
        setGlobalProxyFromEnv: () => {
          throw new Error("Invalid proxy URL: http://bad host");
        },
      }),
    );

    expect(restore).toBeUndefined();
    expect(stderr).toContain(
      "Ignoring HTTP_PROXY, which is not a valid proxy URL",
    );
  });
});

/** Start `server` on a free local port and return its URL. */
async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe.skipIf(
  !(http as { setGlobalProxyFromEnv?: unknown }).setGlobalProxyFromEnv,
)("applyEnvProxy with Node's fetch", () => {
  // The test preload replaces fetch with a mock that rejects every request
  const realFetch = (globalThis as { __originalFetch?: typeof fetch })
    .__originalFetch as typeof fetch;

  test("sends fetch requests through the proxy, except NO_PROXY hosts", async () => {
    const target = http.createServer((_req, res) => res.end("ok"));
    // Depending on its version, undici forwards plain-HTTP requests to the
    // proxy or opens a CONNECT tunnel for them. The proxy refuses both.
    const proxied: string[] = [];
    const proxy = http.createServer((req, res) => {
      proxied.push(new URL(req.url ?? "").host);
      res.writeHead(502).end();
    });
    proxy.on("connect", (req, socket) => {
      proxied.push(req.url ?? "");
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    const targetUrl = await listen(target);
    const proxyUrl = await listen(proxy);

    const restore = withEnv({ HTTP_PROXY: proxyUrl }, () => applyEnvProxy());
    try {
      await realFetch(targetUrl).catch(() => undefined);
      expect(proxied).toEqual([new URL(targetUrl).host]);
    } finally {
      restore?.();
    }

    const bypass = withEnv(
      { HTTP_PROXY: proxyUrl, NO_PROXY: "127.0.0.1" },
      () => applyEnvProxy(),
    );
    try {
      expect(await (await realFetch(targetUrl)).text()).toBe("ok");
      expect(proxied).toHaveLength(1);
    } finally {
      bypass?.();
      target.close();
      proxy.close();
    }
  });
});
