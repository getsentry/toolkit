/**
 * Worker script for concurrent database access tests.
 * Spawned by concurrent.test.ts to simulate multiple CLI instances.
 *
 * Usage: pnpm ts test/lib/db/concurrent-worker.ts <config-dir> <worker-id> <operation>
 *
 * Operations:
 *   write-dsn     - Write a unique DSN cache entry
 *   write-project - Write a unique project cache entry
 *   read-write    - Mixed read/write operations
 *   claim-envelopes - Claim stored telemetry envelopes until none are left
 *   refresh-token - Force an OAuth refresh of the stored login
 */

import { mkdirSync } from "node:fs";
import { logger } from "../../../src/lib/logger.js";

/** Read the worker's CLI arguments, exiting with usage help when one is missing. */
function readWorkerArgs(): {
  configDir: string;
  workerId: string;
  operation: string;
} {
  const [configDir, workerId, operation] = process.argv.slice(2);
  if (!(configDir && workerId && operation)) {
    logger.error(
      "Usage: pnpm ts concurrent-worker.ts <config-dir> <worker-id> <operation>",
    );
    process.exit(1);
  }
  return { configDir, workerId, operation };
}

// Set config dir from CLI arg before importing db modules
const { configDir, workerId, operation } = readWorkerArgs();

// Ensure config dir exists
mkdirSync(configDir, { recursive: true });

// Set env var before importing db modules
// Set env var before importing db modules
process.env["SENTRY_CONFIG_DIR"] = configDir;

// Now import db modules (they'll use the env var)
const { setCachedDsn, getCachedDsn } =
  await import("../../../src/lib/db/dsn-cache.js");
const { setCachedProject, getCachedProject } =
  await import("../../../src/lib/db/project-cache.js");
const { closeDatabase } = await import("../../../src/lib/db/index.js");
const { createEnvelopeStore } =
  await import("../../../src/lib/telemetry/offline-store.js");
const { refreshToken } = await import("../../../src/lib/db/auth.js");

type WorkerResult = {
  workerId: string;
  operation: string;
  success: boolean;
  error?: string;
  data?: unknown;
};

async function writeDsn(): Promise<WorkerResult> {
  const directory = `/test/project-${workerId}`;
  const dsn = `https://key${workerId}@sentry.io/123${workerId}`;

  setCachedDsn(directory, {
    dsn,
    projectId: `123${workerId}`,
    orgId: "456",
    source: "env_file",
  });

  // Verify write
  const cached = getCachedDsn(directory);
  if (cached?.dsn !== dsn) {
    return {
      workerId,
      operation: "write-dsn",
      success: false,
      error: `Verification failed: expected ${dsn}, got ${cached?.dsn}`,
    };
  }

  return {
    workerId,
    operation: "write-dsn",
    success: true,
    data: { directory, dsn },
  };
}

async function writeProject(): Promise<WorkerResult> {
  const orgId = "org-456";
  const projectId = `proj-${workerId}`;

  setCachedProject(orgId, projectId, {
    orgSlug: "test-org",
    orgName: "Test Org",
    projectSlug: `project-${workerId}`,
    projectName: `Project ${workerId}`,
  });

  // Verify write
  const cached = getCachedProject(orgId, projectId);
  if (cached?.projectSlug !== `project-${workerId}`) {
    return {
      workerId,
      operation: "write-project",
      success: false,
      error: `Verification failed: expected project-${workerId}, got ${cached?.projectSlug}`,
    };
  }

  return {
    workerId,
    operation: "write-project",
    success: true,
    data: { orgId, projectId },
  };
}

async function readWrite(): Promise<WorkerResult> {
  // Mixed operations: write DSN, read it back, write project, read it back
  const iterations = 5;
  const results: string[] = [];

  for (let i = 0; i < iterations; i++) {
    const directory = `/test/worker-${workerId}-iter-${i}`;
    const dsn = `https://key${workerId}${i}@sentry.io/${workerId}${i}`;

    setCachedDsn(directory, {
      dsn,
      projectId: `${workerId}${i}`,
      source: "env_file",
    });

    const cached = getCachedDsn(directory);
    if (cached?.dsn !== dsn) {
      return {
        workerId,
        operation: "read-write",
        success: false,
        error: `Iteration ${i}: expected ${dsn}, got ${cached?.dsn}`,
      };
    }

    results.push(`iter-${i}-ok`);
  }

  return {
    workerId,
    operation: "read-write",
    success: true,
    data: { iterations, results },
  };
}

function claimEnvelopes(): WorkerResult {
  const store = createEnvelopeStore();
  const claimed: unknown[] = [];
  while (true) {
    const batch = store.claim(3);
    if (batch.length === 0) {
      break;
    }
    claimed.push(...batch.map((envelope) => envelope[0].event_id));
  }
  return {
    workerId,
    operation: "claim-envelopes",
    success: true,
    data: claimed,
  };
}

async function forceRefresh(): Promise<WorkerResult> {
  const { token } = await refreshToken({ force: true });
  return { workerId, operation: "refresh-token", success: true, data: token };
}

async function main(): Promise<void> {
  let result: WorkerResult;

  try {
    switch (operation) {
      case "write-dsn":
        result = await writeDsn();
        break;
      case "write-project":
        result = await writeProject();
        break;
      case "read-write":
        result = await readWrite();
        break;
      case "claim-envelopes":
        result = claimEnvelopes();
        break;
      case "refresh-token":
        result = await forceRefresh();
        break;
      default:
        result = {
          workerId,
          operation,
          success: false,
          error: `Unknown operation: ${operation}`,
        };
    }
  } catch (error) {
    result = {
      workerId,
      operation,
      success: false,
      error:
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error),
    };
  } finally {
    closeDatabase();
  }

  // Output result as JSON for parent process to parse
  // oxlint-disable-next-line no-console -- the parent test reads the result from stdout.
  console.log(JSON.stringify(result));
}

void main();
