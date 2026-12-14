/**
 * Runs a real Symbolicator for the symbolication e2e tests.
 *
 * The binary is a pinned Symbolicator release, downloaded once into
 * `node_modules/.cache/symbolicator/` and checked against its SHA-256.
 * `SYMBOLICATOR_BIN` points at a binary of your own instead, for a platform
 * the release does not cover or a Symbolicator built from source.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { originalFetch } from "../helpers.js";

// The test preload replaces `fetch` with a stub that rejects every call.
const fetch = originalFetch();

const VERSION = "26.11.0";

/** Release asset and SHA-256 by `${process.platform}-${process.arch}`. */
const RELEASE_ASSETS: Record<string, { asset: string; sha256: string }> = {
  "linux-x64": {
    asset: "symbolicator-Linux-x86_64",
    sha256: "bc6bb0432b1a246356ae64d886d3707d7bd62a56f8b3efa1c5815a1b78401071",
  },
  "linux-arm64": {
    asset: "symbolicator-Linux-aarch64",
    sha256: "c0c90c02914162dbe38e471936b0e8b6c5fed5f89f80a2b56293f5db65cfcdd4",
  },
  "darwin-x64": {
    asset: "symbolicator-Darwin-universal",
    sha256: "0bedbd3759372689cc90dbca94c3b78531708672908a3f6b4897fcb9407f3413",
  },
  "darwin-arm64": {
    asset: "symbolicator-Darwin-universal",
    sha256: "0bedbd3759372689cc90dbca94c3b78531708672908a3f6b4897fcb9407f3413",
  },
};

const CACHE_DIR = join(
  import.meta.dirname,
  "../../node_modules/.cache/symbolicator",
  VERSION,
);

/** Whether `bin` starts on this machine (the Linux release needs glibc 2.38+). */
function runs(bin: string): boolean {
  return spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0;
}

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function download(asset: string, sha256: string): Promise<string> {
  const bin = join(CACHE_DIR, asset);
  // CI restores this directory from its cache, so check the copy too.
  if (existsSync(bin) && sha256Of(await readFile(bin)) === sha256) {
    return bin;
  }
  const url = `https://github.com/getsentry/symbolicator/releases/download/${VERSION}/${asset}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Downloading ${url} failed: HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = sha256Of(bytes);
  if (actual !== sha256) {
    throw new Error(`${url} has SHA-256 ${actual}, expected ${sha256}`);
  }
  await mkdir(CACHE_DIR, { recursive: true });
  const partial = `${bin}.${process.pid}.partial`;
  await writeFile(partial, bytes);
  await chmod(partial, 0o755);
  await rename(partial, bin);
  return bin;
}

/**
 * Find a Symbolicator binary that runs here, or explain why there is none.
 *
 * Returns a `skip` reason instead of throwing, so a laptop without a usable
 * binary skips these tests. CI sets `CI`, and fails instead.
 */
export async function findSymbolicator(): Promise<
  { bin: string } | { skip: string }
> {
  const fromEnv = process.env["SYMBOLICATOR_BIN"];
  let result: { bin: string } | { skip: string };
  if (fromEnv) {
    result = runs(fromEnv)
      ? { bin: fromEnv }
      : { skip: `SYMBOLICATOR_BIN=${fromEnv} does not run` };
  } else {
    const release = RELEASE_ASSETS[`${process.platform}-${process.arch}`];
    if (release) {
      const bin = await download(release.asset, release.sha256);
      result = runs(bin)
        ? { bin }
        : {
            skip: `Symbolicator ${VERSION} does not run here (the Linux build needs glibc 2.38+); set SYMBOLICATOR_BIN`,
          };
    } else {
      result = {
        skip: `No Symbolicator ${VERSION} release for ${process.platform}-${process.arch}; set SYMBOLICATOR_BIN`,
      };
    }
  }
  if ("skip" in result && process.env["CI"]) {
    throw new Error(result.skip);
  }
  return result;
}

/** A free localhost port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (typeof address !== "object" || !address) {
    throw new Error("Could not get a free port");
  }
  return address.port;
}

export type Symbolicator = {
  /** POST a request to a Symbolicator endpoint and return its JSON reply. */
  request: (path: string, body: unknown) => Promise<SymbolicationResponse>;
  stop: () => Promise<void>;
};

/** The parts of Symbolicator's `CompletedSymbolicationResponse` tests read. */
export type SymbolicationResponse = {
  status: string;
  stacktraces: { frames: Record<string, unknown>[] }[];
  errors?: { type: string; abs_path?: string }[];
  modules?: Record<string, unknown>[];
};

/** Poll Symbolicator's healthcheck until it answers. */
async function waitForHealthcheck(
  url: string,
  proc: ChildProcess,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error("Symbolicator exited early");
    }
    // oxlint-disable-next-line no-await-in-loop -- polls until the server answers
    const healthy = await fetch(`${url}/healthcheck`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- polls until the server answers
    await sleep(100);
  }
  throw new Error("Symbolicator did not start in 30s");
}

export async function startSymbolicator(bin: string): Promise<Symbolicator> {
  const dir = await mkdtemp(join(tmpdir(), "sentry-symbolicator-"));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const configPath = join(dir, "config.yml");
  // The mock Sentry listens on localhost, which Symbolicator refuses to
  // connect to unless `connect_to_reserved_ips` is set.
  await writeFile(
    configPath,
    [
      `bind: "127.0.0.1:${port}"`,
      `cache_dir: "${join(dir, "cache")}"`,
      "connect_to_reserved_ips: true",
      "logging:",
      "  level: warn",
      "",
    ].join("\n"),
  );

  let output = "";
  const proc: ChildProcess = spawn(bin, ["--config", configPath, "run"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout?.on("data", (d: Buffer) => {
    output += d;
  });
  proc.stderr?.on("data", (d: Buffer) => {
    output += d;
  });

  const stop = async () => {
    if (proc.exitCode === null) {
      const exited = new Promise((resolve) => proc.once("exit", resolve));
      proc.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  };

  try {
    await waitForHealthcheck(url, proc);
  } catch (error) {
    await stop();
    throw new Error(`${(error as Error).message}:\n${output}`);
  }

  return {
    async request(path, body) {
      // `timeout` makes Symbolicator answer when it is done, not with a
      // `pending` status to poll.
      const response = await fetch(`${url}${path}?timeout=60`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error(
          `Symbolicator ${path}: HTTP ${response.status}\n${await response.text()}\n${output}`,
        );
      }
      return (await response.json()) as SymbolicationResponse;
    },
    stop,
  };
}
