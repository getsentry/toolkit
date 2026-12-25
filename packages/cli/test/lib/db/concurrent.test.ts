/**
 * Concurrent Database Access Tests
 *
 * Tests that multiple CLI processes can safely access the SQLite database
 * simultaneously without SQLITE_BUSY errors or data corruption.
 *
 * These tests spawn Node subprocesses that run the TypeScript sources to simulate real concurrent
 * CLI usage (e.g., multiple terminals, CI jobs, editor integrations).
 */

import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createEnvelope } from "@sentry/core";
import { beforeEach, describe, expect, test } from "vitest";

function noop(): void {
  // Intentionally empty — absorbs async spawn errors
}

import { setAuthToken } from "../../../src/lib/db/auth.js";
import { getCachedDsn } from "../../../src/lib/db/dsn-cache.js";
import {
  CONFIG_DIR_ENV_VAR,
  closeDatabase,
} from "../../../src/lib/db/index.js";
import { getCachedProject } from "../../../src/lib/db/project-cache.js";
import { createEnvelopeStore } from "../../../src/lib/telemetry/offline-store.js";
import { useEnvSandbox, useTestConfigDir } from "../../helpers.js";

const WORKER_SCRIPT = join(import.meta.dirname, "concurrent-worker.ts");

type WorkerResult = {
  workerId: string;
  operation: string;
  success: boolean;
  error?: string;
  data?: unknown;
};

/**
 * Spawn a worker process and wait for its result.
 */
async function spawnWorker(
  configDir: string,
  workerId: string,
  operation: string,
): Promise<WorkerResult> {
  const requireShim = pathToFileURL(
    join(import.meta.dirname, "../../../script/require-shim.mjs"),
  ).href;
  const proc = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--import",
      requireShim,
      WORKER_SCRIPT,
      configDir,
      workerId,
      operation,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  proc.on("error", noop);

  let stdout = "";
  let stderr = "";
  proc.stdout.on("data", (d: Buffer) => {
    stdout += d;
  });
  proc.stderr.on("data", (d: Buffer) => {
    stderr += d;
  });

  const exitCode = await new Promise<number>((done) =>
    proc.on("close", (code) => done(code ?? 1)),
  );

  if (exitCode !== 0) {
    return {
      workerId,
      operation,
      success: false,
      error: `Process exited with code ${exitCode}: ${stderr || stdout}`,
    };
  }

  try {
    return JSON.parse(stdout.trim());
  } catch {
    return {
      workerId,
      operation,
      success: false,
      error: `Failed to parse worker output: ${stdout}`,
    };
  }
}

/**
 * Spawn multiple workers concurrently and collect results.
 */
async function spawnWorkersConcurrently(
  configDir: string,
  workerCount: number,
  operation: string,
): Promise<WorkerResult[]> {
  const promises: Promise<WorkerResult>[] = [];

  for (let i = 0; i < workerCount; i++) {
    promises.push(spawnWorker(configDir, String(i), operation));
  }

  return await Promise.all(promises);
}

/**
 * OAuth token endpoint that rotates like Sentry's: it refreshes one request
 * at a time, and only with the current refresh token.
 */
async function startTokenServer() {
  let current = 0;
  let inFlight = false;
  const rejected: string[] = [];
  async function respond(presented: string, res: ServerResponse) {
    res.setHeader("Content-Type", "application/json");
    if (inFlight || presented !== `refresh-${current}`) {
      rejected.push(presented);
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "invalid_grant" }));
      return;
    }
    inFlight = true;
    await sleep(1000);
    current += 1;
    inFlight = false;
    res.end(
      JSON.stringify({
        access_token: `access-${current}`,
        refresh_token: `refresh-${current}`,
        expires_in: 3600,
        token_type: "bearer",
      }),
    );
  }
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    req.on("end", () => {
      void respond(new URLSearchParams(body).get("refresh_token") ?? "", res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    rejected,
    issued: () => current,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("concurrent database access", () => {
  const getConfigDir = useTestConfigDir("concurrent-");
  useEnvSandbox([
    "SENTRY_CLIENT_ID",
    "SENTRY_AUTH_TOKEN",
    "SENTRY_TOKEN",
    "SENTRY_FORCE_ENV_TOKEN",
  ]);

  beforeEach(async () => {
    // Pre-create the database before spawning workers.
    // This ensures schema initialization completes before concurrent access,
    // which avoids lock contention during initial table creation.
    const { getDatabase } = await import("../../../src/lib/db/index.js");
    getDatabase();
    closeDatabase();
  });

  test("multiple processes can write DSN cache entries simultaneously", async () => {
    const workerCount = 5;
    const results = await spawnWorkersConcurrently(
      getConfigDir(),
      workerCount,
      "write-dsn",
    );

    // All workers should succeed
    expect(results.filter((r) => !r.success)).toHaveLength(0);

    // Verify all entries are present in the database
    closeDatabase(); // Close to re-open with fresh connection
    process.env[CONFIG_DIR_ENV_VAR] = getConfigDir();

    for (let i = 0; i < workerCount; i++) {
      const directory = `/test/project-${i}`;
      const cached = getCachedDsn(directory);
      expect(cached).toBeDefined();
      expect(cached?.dsn).toBe(`https://key${i}@sentry.io/123${i}`);
    }
  });

  test("multiple processes can write project cache entries simultaneously", async () => {
    const workerCount = 5;
    const results = await spawnWorkersConcurrently(
      getConfigDir(),
      workerCount,
      "write-project",
    );

    // All workers should succeed
    expect(results.filter((r) => !r.success)).toHaveLength(0);

    // Verify all entries are present
    closeDatabase();
    process.env[CONFIG_DIR_ENV_VAR] = getConfigDir();

    for (let i = 0; i < workerCount; i++) {
      const cached = getCachedProject("org-456", `proj-${i}`);
      expect(cached).toBeDefined();
      expect(cached?.projectSlug).toBe(`project-${i}`);
    }
  });

  test("mixed read/write operations from multiple processes succeed", async () => {
    const workerCount = 5;
    const results = await spawnWorkersConcurrently(
      getConfigDir(),
      workerCount,
      "read-write",
    );

    // All workers should succeed
    expect(results.filter((r) => !r.success)).toHaveLength(0);

    // Each worker did 5 iterations, verify some entries
    closeDatabase();
    process.env[CONFIG_DIR_ENV_VAR] = getConfigDir();

    for (let w = 0; w < workerCount; w++) {
      for (let i = 0; i < 5; i++) {
        const directory = `/test/worker-${w}-iter-${i}`;
        const cached = getCachedDsn(directory);
        expect(cached).toBeDefined();
        expect(cached?.dsn).toBe(`https://key${w}${i}@sentry.io/${w}${i}`);
      }
    }
  });

  test("processes claiming stored telemetry never get the same envelope", async () => {
    const store = createEnvelopeStore();
    const ids = Array.from({ length: 60 }, (_, i) => `event-${i}`);
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- stores the envelopes in id order
      await store.push(
        createEnvelope({ event_id: id }, [
          [{ type: "event" }, { event_id: id }],
        ] as never),
      );
    }
    closeDatabase();

    const results = await spawnWorkersConcurrently(
      getConfigDir(),
      4,
      "claim-envelopes",
    );

    expect(results.filter((r) => !r.success)).toHaveLength(0);
    const claimed = results.flatMap((r) => r.data as string[]);
    expect(claimed.sort()).toEqual([...ids].sort());
  });

  test("processes refreshing one login at once never send a rotated refresh token", async () => {
    process.env["SENTRY_CLIENT_ID"] = "test-client-id";
    const server = await startTokenServer();
    try {
      setAuthToken("access-0", 3600, "refresh-0", { host: server.url });
      closeDatabase();

      const results = await spawnWorkersConcurrently(
        getConfigDir(),
        4,
        "refresh-token",
      );

      expect(results.filter((r) => !r.success)).toEqual([]);
      expect(server.rejected).toEqual([]);
      const issued = Array.from(
        { length: server.issued() },
        (_, i) => `access-${i + 1}`,
      );
      for (const result of results) {
        expect(issued).toContain(result.data);
      }
    } finally {
      await server.close();
    }
  });

  test("handles contention without SQLITE_BUSY errors", async () => {
    // Run a larger batch to increase contention likelihood
    const workerCount = 10;
    const results = await spawnWorkersConcurrently(
      getConfigDir(),
      workerCount,
      "write-dsn",
    );

    // Check for SQLITE_BUSY errors specifically
    const busyErrors = results.filter(
      (r) => !r.success && r.error?.includes("SQLITE_BUSY"),
    );
    expect(busyErrors).toHaveLength(0);

    // All should succeed thanks to WAL mode and busy_timeout
    const failures = results.filter((r) => !r.success);
    expect(failures).toHaveLength(0);
  });
});
