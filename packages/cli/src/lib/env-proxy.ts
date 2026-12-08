/**
 * Proxy support for the CLI's HTTP requests, from the environment.
 *
 * Node's `fetch` ignores `HTTPS_PROXY`, `HTTP_PROXY`, and `NO_PROXY` unless
 * `NODE_USE_ENV_PROXY=1` is set when Node starts. The CLI turns the same
 * support on at startup with `http.setGlobalProxyFromEnv()`, which Node 24.14+
 * and 25.4+ have, the standalone binary included. The HTTP/1.1 upload
 * dispatcher (`http1-dispatcher.ts`) is built from the global dispatcher's
 * class, so uploads use the proxy too. Bun's `fetch` reads these variables
 * on its own.
 *
 * Only the CLI entry point calls this: the library (`createSentrySDK`) leaves
 * the host process's global dispatcher alone.
 */

import http from "node:http";
import { getEnv } from "./env.js";
import { stringifyUnknown } from "./errors.js";
import { logger } from "./logger.js";

const log = logger.withTag("http");

/** The part of `node:http` this reads. */
type ProxyRuntime = {
  /** Node 24.14+ and 25.4+. Returns a function that undoes it. */
  setGlobalProxyFromEnv?: (env: NodeJS.ProcessEnv) => () => void;
};

/**
 * Route HTTP requests through the proxy that `HTTPS_PROXY`/`HTTP_PROXY` (or
 * their lowercase forms) name, except for hosts in `NO_PROXY`. Call it before
 * the first request.
 *
 * @param runtime - `node:http`, or a stand-in in tests
 * @returns A function that restores the previous global dispatcher and
 *   agents, or `undefined` when nothing changed
 */
export function applyEnvProxy(
  runtime: ProxyRuntime = http as ProxyRuntime,
): (() => void) | undefined {
  const env = getEnv();
  const proxyVar = [
    "https_proxy",
    "HTTPS_PROXY",
    "http_proxy",
    "HTTP_PROXY",
  ].find((name) => env[name]);
  if (!proxyVar || process.versions["bun"] !== undefined) {
    return;
  }
  if (!runtime.setGlobalProxyFromEnv) {
    if (env["NODE_USE_ENV_PROXY"] !== "1") {
      log.warn(
        `Node.js ${process.version} ignores ${proxyVar} unless NODE_USE_ENV_PROXY=1 is set (Node.js 22.21+). ` +
          "Use Node.js 24.14+ or the standalone binary to have it honored by default.",
      );
    }
    return;
  }
  try {
    return runtime.setGlobalProxyFromEnv(env);
  } catch (error) {
    log.warn(
      `Ignoring ${proxyVar}, which is not a valid proxy URL: ${stringifyUnknown(error)}`,
    );
    return;
  }
}
