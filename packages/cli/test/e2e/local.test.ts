/** Real CLI process coverage for daemon discovery, isolated telemetry and leases. */
import { execFile, spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { existsSync, rmSync } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  stat,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runCli } from "../fixture.js";
import { at, must, useTestConfigDir } from "../helpers.js";

const sentryNodePath = createRequire(import.meta.url).resolve("@sentry/node");

/** URLs returned by session creation. */
type Session = {
  id: string;
  ingestUrl: string;
  streamUrl: string;
};

type ListedSession = {
  id: string;
  label: string;
  state: string;
  streamUrl: string;
};

/** Read the next session list that the daemon's `/stream` sends. */
async function nextSessionList(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  buffered: { text: string },
): Promise<ListedSession[]> {
  while (true) {
    const end = buffered.text.indexOf("\n\n");
    if (end !== -1) {
      const frame = buffered.text.slice(0, end);
      buffered.text = buffered.text.slice(end + 2);
      expect(frame).toContain("event: sentry.local.sessions");
      return (
        JSON.parse(at(frame.match(/data: (.+)/)!, 1)) as {
          sessions: ListedSession[];
        }
      ).sessions;
    }
    // oxlint-disable-next-line no-await-in-loop -- reads one SSE frame at a time
    const chunk = await reader.read();
    if (chunk.done) throw new Error("Session list stream closed");
    buffered.text += new TextDecoder().decode(chunk.value);
  }
}

/** The daemon's current session list, read once from its `/stream`. */
async function listSessions(session: Session): Promise<ListedSession[]> {
  const response = await fetch(new URL("/stream", session.streamUrl), {
    signal: AbortSignal.timeout(5000),
  });
  const reader = response.body!.getReader();
  try {
    return await nextSessionList(reader, { text: "" });
  } finally {
    await reader.cancel();
  }
}

const fetch = (globalThis as { __originalFetch: typeof globalThis.fetch })
  .__originalFetch;
const getConfigDir = useTestConfigDir("local-e2e-");

async function cli(...args: string[]) {
  return await runCli(["local", ...args, "--json"], {
    env: {
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_AUTH_TOKEN: "",
      SENTRY_TOKEN: "",
    },
  });
}

/**
 * A TCP listener that holds a port and never answers. It reads what clients
 * send, so it sees them disconnect and `close()` does not wait on them.
 */
function createSilentServer() {
  return createServer((socket) => socket.resume());
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

/**
 * Ports Node's fetch refuses to dial ("bad port"), though a server can bind
 * them. Returns one that is free here, or undefined if all are taken.
 */
async function freeFetchBlockedPort(): Promise<number | undefined> {
  for (const port of [6000, 6665, 6666, 6667, 6668, 6669, 6697, 10080]) {
    const server = createServer();
    // oxlint-disable-next-line no-await-in-loop -- tries ports in order and stops at the first free one
    const bound = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (bound) {
      // oxlint-disable-next-line no-await-in-loop -- tries ports in order and stops at the first free one
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return port;
    }
  }
  return undefined;
}

async function createSession(
  label: string,
  port: number,
  maxEnvelopes?: number,
): Promise<Session> {
  const result = await cli(
    "session",
    "create",
    label,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    ...(maxEnvelopes === undefined
      ? []
      : ["--max-envelopes", String(maxEnvelopes)]),
  );
  expect(result.exitCode, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Session;
}

/** The lines the app wrote, from the log records of a `local run --json` stream. */
function appLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(
      (record) =>
        record["type"] === "log" &&
        (record["attributes"] as Record<string, unknown> | undefined)?.[
          "log.iostream"
        ] !== undefined,
    )
    .map((record) => String(record["message"]));
}

async function ingest(session: Session, eventId: string, message: string) {
  const response = await fetch(session.ingestUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: `${JSON.stringify({ event_id: eventId })}\n{"type":"event"}\n${JSON.stringify({ event_id: eventId, message })}`,
  });
  expect(response.status).toBe(200);
}

/** The raw envelopes a session holds. */
async function rawEnvelopes(session: string): Promise<string[]> {
  const listed = await cli("envelope", "list", session);
  expect(listed.exitCode, listed.stderr).toBe(0);
  const { envelopes } = JSON.parse(listed.stdout) as {
    envelopes: { id: string }[];
  };
  const raw: string[] = [];
  for (const { id } of envelopes) {
    // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
    const viewed = await cli("envelope", "view", session, id);
    expect(viewed.exitCode, viewed.stderr).toBe(0);
    const { data } = JSON.parse(viewed.stdout) as { data: string };
    raw.push(Buffer.from(data, "base64").toString());
  }
  return raw;
}

afterEach(async () => {
  await cli("daemon", "stop");
  await expect
    .poll(
      async () => {
        const status = await cli("daemon", "status");
        return JSON.parse(status.stdout) as unknown;
      },
      { timeout: 10_000 },
    )
    .toEqual({ daemon: null });
});

describe("Local daemon E2E", () => {
  test("human session and daemon summaries advertise a plain viewer link without changing JSON", async () => {
    const port = await availablePort();
    const env = {
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_AUTH_TOKEN: "",
      SENTRY_TOKEN: "",
    };
    const created = await runCli(
      [
        "local",
        "session",
        "create",
        "viewer-link",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      { env },
    );
    expect(created.exitCode, created.stderr).toBe(0);
    const { id } = JSON.parse(
      (await cli("session", "view", "viewer-link")).stdout,
    ) as { id: string };
    for (const [result, session] of [
      [created, id],
      [await runCli(["local", "session", "view", "viewer-link"], { env }), id],
      [await runCli(["local", "daemon", "status"], { env }), null],
    ] as const) {
      expect(result.exitCode, result.stderr).toBe(0);
      const link = result.stdout.match(/View events at (https:\/\/\S+)/)?.[1];
      expect(link).toBeTruthy();
      const url = new URL(link!);
      expect(url.origin).toBe("https://local.sentry.dev");
      expect(url.searchParams.get("url")).toBe(
        `http://127.0.0.1:${port}/stream`,
      );
      // Session summaries name their session.
      expect(url.searchParams.get("session")).toBe(session);
    }
    const json = await cli("session", "view", "viewer-link");
    expect(json.stdout).not.toContain("View events at");
    expect(JSON.parse(json.stdout).label).toBe("viewer-link");
  }, 30_000);

  test("human list output is a table", async () => {
    const env = {
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_AUTH_TOKEN: "",
      SENTRY_TOKEN: "",
    };
    const session = await createSession("lists", await availablePort());
    await ingest(session, "a".repeat(32), "listed event");

    for (const command of ["session", "envelope"]) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const human = await runCli(
        ["local", command, "list", ...(command === "session" ? [] : ["lists"])],
        { env },
      );
      expect(human.exitCode, human.stderr).toBe(0);
      expect(human.stdout).toMatch(/│ ID +│/);
      expect(human.stdout).not.toContain("{");
    }
  }, 30_000);

  test("hosted session discovery switches isolated streams and preserves retained sessions", async () => {
    const port = await availablePort();
    const web = await createSession("web", port);
    const worker = await createSession("worker", port);
    await ingest(web, "web-id", "web-only");
    await ingest(worker, "worker-id", "worker-only");
    const origin = { Origin: "https://local.sentry.dev" };
    // A user only needs the daemon address; /stream sends the session list.
    const listing = await fetch(`http://127.0.0.1:${port}/stream`, {
      headers: origin,
      signal: AbortSignal.timeout(10_000),
    });
    expect(listing.status).toBe(200);
    expect(listing.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://local.sentry.dev",
    );
    const listReader = listing.body!.getReader();
    const buffered = { text: "" };
    try {
      const sessions = await nextSessionList(listReader, buffered);
      expect(sessions).toHaveLength(2);
      expect(JSON.stringify(sessions)).not.toContain("ingestUrl");
      expect(sessions.find((s) => s.id === web.id)?.streamUrl).toBe(
        `http://127.0.0.1:${port}/stream/${web.id}`,
      );
      for (const [id, expected, excluded] of [
        [web.id, "web-only", "worker-only"],
        [worker.id, "worker-only", "web-only"],
        [web.id, "web-only", "worker-only"],
      ] as const) {
        const session = sessions.find((s) => s.id === id)!;
        // oxlint-disable-next-line no-await-in-loop -- opens one session stream at a time
        const stream = await fetch(session.streamUrl, {
          headers: origin,
          signal: AbortSignal.timeout(5000),
        });
        const reader = stream.body!.getReader();
        try {
          let text = "";
          while (!text.includes(expected)) {
            // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
            const chunk = await reader.read();
            if (chunk.done) throw new Error("Stream closed");
            text += new TextDecoder().decode(chunk.value);
          }
          expect(text).not.toContain(excluded);
        } finally {
          // oxlint-disable-next-line no-await-in-loop -- opens one session stream at a time
          await reader.cancel();
        }
      }
      // Closing a session updates the open list right away.
      expect((await cli("session", "close", worker.id)).exitCode).toBe(0);
      const refreshed = await nextSessionList(listReader, buffered);
      expect(refreshed.find((s) => s.id === worker.id)?.state).toBe("retained");
    } finally {
      await listReader.cancel();
    }
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/stream`, {
          headers: { Origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/stream`, {
          method: "POST",
          headers: origin,
        })
      ).status,
    ).toBe(403);
    const preflight = await fetch(`http://127.0.0.1:${port}/stream`, {
      method: "OPTIONS",
      headers: {
        ...origin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Private-Network")).toBe(
      "true",
    );
    expect(
      JSON.parse((await cli("envelope", "list", worker.id)).stdout).envelopes,
    ).toHaveLength(1);
  }, 30_000);

  test("session restart ends the old app, not only its shell", async () => {
    const port = await availablePort();
    const url = `http://127.0.0.1:${port}`;
    const script = join(getConfigDir(), "app.cjs");
    // It answers with its own PID, and a request to /stop ends it.
    await writeFile(
      script,
      `require("http").createServer((q, r) => r.end(String(process.pid), () => q.url === "/stop" && process.exit())).listen(${port}, "127.0.0.1")`,
    );
    const pid = async () => {
      const response = await fetch(url).catch(() => undefined);
      return response && Number(await response.text());
    };
    const run = runCli(
      [
        "local",
        "run",
        "--session",
        "tree",
        "--port",
        String(await availablePort()),
        "--app",
        `api="${process.execPath}" "${script}"`,
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );
    await expect.poll(pid, { timeout: 30_000 }).toBeTypeOf("number");
    const old = must(await pid());

    const restarted = await cli("session", "restart", "tree", "api");
    expect(restarted.exitCode, restarted.stderr).toBe(0);
    expect(() => process.kill(old, 0)).toThrow("ESRCH");
    await expect.poll(pid, { timeout: 30_000 }).toBeTypeOf("number");
    expect(await pid()).not.toBe(old);

    await fetch(`${url}/stop`);
    expect((await run).exitCode).toBe(0);
  }, 90_000);

  // Only Linux runners have a Docker that runs Linux containers.
  const hasDocker =
    process.platform === "linux" &&
    spawnSync("docker", ["compose", "version"]).status === 0 &&
    spawnSync("docker", ["info"]).status === 0;
  test.skipIf(!hasDocker)(
    "docker compose services send to the run by name",
    { timeout: 120_000 },
    async () => {
      const cwd = join(getConfigDir(), `compose-${process.pid}`);
      await mkdir(cwd, { recursive: true });
      const send = (service: string) =>
        [
          "{}",
          '{"type":"event"}',
          JSON.stringify({
            event_id: service.padEnd(32, "0"),
            message: `from ${service}`,
          }),
        ].join("\n");
      const service = (name: string, more: object = {}) => ({
        image: "busybox:1.37",
        command: [
          "sh",
          "-c",
          `wget -q -O- --header 'Content-Type: application/x-sentry-envelope' --post-data '${send(name)}' $$SENTRY_SPOTLIGHT`,
        ],
        ...more,
      });
      await writeFile(
        join(cwd, "compose.yaml"),
        JSON.stringify({
          services: {
            aa: service("aa"),
            // Docker takes no extra_hosts with it.
            bb: service("bb", { network_mode: "host" }),
          },
        }),
      );
      const options = {
        cwd,
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      };
      try {
        const port = String(await availablePort());
        const run = await runCli(
          // Typed, as a file with only ready-made images isn't started by itself.
          [
            "local",
            "run",
            "stack",
            "--port",
            port,
            "--",
            "docker",
            "compose",
            "up",
          ],
          options,
        );
        expect(run).toMatchObject({ exitCode: 0 });
        for (const name of ["aa", "bb"]) {
          // oxlint-disable-next-line no-await-in-loop -- one query per service
          const { stdout } = await runCli(
            [
              "issue",
              "list",
              "@local/stack",
              "-q",
              `process:${name}`,
              "--json",
            ],
            options,
          );
          const titles = (
            JSON.parse(stdout) as { data: { title: string }[] }
          ).data.map(({ title }) => title);
          expect(titles).toEqual([`from ${name}`]);
        }
      } finally {
        spawnSync("docker", ["compose", "down", "-t", "0"], { cwd });
      }
    },
  );

  test.skipIf(!hasDocker).each([
    { how: "when the other app ends", session: "app-ends", exitCode: 0 },
    // The other app stops at once, which must not stop Compose a second time.
    { how: "on Ctrl-C", session: "ctrl-c", exitCode: 130 },
  ])(
    "docker compose given with --app sends to the run and gets time to stop $how",
    { timeout: 120_000 },
    async ({ session, exitCode }) => {
      const cwd = join(getConfigDir(), `compose-${session}-${process.pid}`);
      await mkdir(cwd, { recursive: true });
      const event = '{}\\n{"type":"event"}\\n{"message":"from the image"}';
      await writeFile(
        join(cwd, "compose.yaml"),
        JSON.stringify({
          services: {
            db: {
              image: "busybox:1.37",
              stop_grace_period: "30s",
              command: [
                "sh",
                "-c",
                // Other apps get 5 seconds to stop.
                `trap 'sleep 7; exit 3' TERM; printf '${event}' > /tmp/e; wget -q -O- --header 'Content-Type: application/x-sentry-envelope' --post-file /tmp/e $$SENTRY_SPOTLIGHT; touch /ready; while :; do sleep 0.2; done`,
              ],
            },
          },
        }),
      );
      // Ends the run once the container has sent its event: by itself, or by
      // interrupting the CLI, which started this app's process group.
      const end =
        session === "ctrl-c"
          ? 'process.kill(Number(execSync(`ps -o ppid= -p $(ps -o pgid= -p ${process.pid})`)), "SIGINT")'
          : "process.exit(0)";
      await writeFile(
        join(cwd, "app.cjs"),
        `const { execSync, spawnSync } = require("child_process");
const check = () => spawnSync("docker", ["compose", "exec", "-T", "db", "test", "-f", "/ready"]).status === 0 ? ${end} : setTimeout(check, 500);
check();`,
      );
      const options = { cwd, env: { SENTRY_CONFIG_DIR: getConfigDir() } };
      try {
        const run = await runCli(
          [
            "local",
            "run",
            `--session=${session}`,
            `--port=${await availablePort()}`,
            "--app",
            "app=node app.cjs",
            "--app",
            "containers=docker compose up",
          ],
          options,
        );
        expect(run.exitCode, run.stderr).toBe(exitCode);
        const state = spawnSync(
          "docker",
          ["compose", "ps", "-a", "--format", "{{.State}} {{.ExitCode}}"],
          { cwd, encoding: "utf-8" },
        );
        expect(state.stdout.trim()).toBe("exited 3");
        const { stdout } = await runCli(
          ["issue", "list", `@local/${session}`, "-q", "process:db", "--json"],
          options,
        );
        expect(stdout).toContain("from the image");
      } finally {
        spawnSync("docker", ["compose", "down", "-t", "0"], { cwd });
      }
    },
  );

  test.skipIf(!hasDocker)(
    "--verify waits for each docker compose service that mentions Sentry",
    { timeout: 120_000 },
    async () => {
      const cwd = join(getConfigDir(), `compose-verify-${process.pid}`);
      const service = async (name: string, script: string) => {
        await mkdir(join(cwd, name), { recursive: true });
        await writeFile(join(cwd, name, "main.sh"), script);
        return {
          image: "busybox:1.37",
          command: ["sh", "/app/main.sh"],
          volumes: [`./${name}:/app`],
          stop_grace_period: "5s",
        };
      };
      const event = '{}\\n{"type":"event"}\\n{"message":"hi"}';
      const send = `printf '${event}' > /tmp/e; wget -q -O- --header 'Content-Type: application/x-sentry-envelope' --post-file /tmp/e $SENTRY_SPOTLIGHT`;
      const run = (onStop: string) =>
        `trap "${onStop}exit" TERM; sleep 60 & wait`;
      const services = {
        aa: await service("aa", `${send}; ${run("")}`),
        // What it sends while it stops comes too late to count.
        bb: await service(
          "bb",
          `late() { ${send}; }; ${run("late; ")} # sentry`,
        ),
        cc: await service("cc", run("")),
      };
      await writeFile(join(cwd, "compose.yaml"), JSON.stringify({ services }));
      const verify = async (...names: string[]) =>
        await runCli(
          [
            "local",
            "run",
            "--verify",
            "--timeout=15",
            `--port=${await availablePort()}`,
            "--",
            "docker",
            "compose",
            "up",
            ...names,
          ],
          { cwd, env: { SENTRY_CONFIG_DIR: getConfigDir() } },
        );
      try {
        const failed = await verify();
        expect(failed.stderr).toContain(
          "aa sent events, but nothing arrived from bb",
        );
        expect(failed.stderr).toContain("Didn't wait for cc (./cc)");
        expect(failed.exitCode).not.toBe(0);
        expect(await verify("aa")).toMatchObject({ exitCode: 0 });
      } finally {
        spawnSync("docker", ["compose", "down", "-t", "0"], { cwd });
      }
    },
  );

  describe("run --detach and --wait", () => {
    /** Run `local run --json` in a new directory with these process-compose processes. */
    async function detach(
      processes: Record<string, object>,
      ...args: string[]
    ) {
      const cwd = join(getConfigDir(), "project");
      await mkdir(cwd, { recursive: true });
      await writeFile(
        join(cwd, "process-compose.yaml"),
        JSON.stringify({ processes }),
      );
      const port = String(await availablePort());
      const flags = ["--port", port, "--json"];
      const result = await runCli(["local", "run", ...args, ...flags], {
        cwd,
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      });
      return {
        ...result,
        record: result.stdout
          ? (JSON.parse(result.stdout) as {
              session: { label: string };
              processes: { name: string; pid?: number; runPid: number }[];
            })
          : undefined,
      };
    }
    let scripts = 0;
    /** A command for the platform's shell that runs `script` with Node.js. */
    async function node(script: string): Promise<string> {
      scripts += 1;
      const path = join(getConfigDir(), `script-${scripts}.cjs`);
      await writeFile(path, script);
      return `"${process.execPath}" "${path}"`;
    }
    // Beside a process that fails, so that `--wait` can't return before it does.
    const neverReady = async () => ({
      command: await node("setInterval(() => {}, 1000)"),
      readiness_probe: { exec: { command: "exit 1" }, failure_threshold: 100 },
    });
    /** An app that answers with its own PID, and not only its shell's. */
    async function server() {
      const port = await availablePort();
      const url = `http://127.0.0.1:${port}`;
      return {
        app: {
          command: await node(
            `console.log("marker", process.env.SENTRY_LOCAL_DETACHED); setTimeout(() => require("http").createServer((q, r) => r.end(String(process.pid))).listen(${port}, "127.0.0.1"), 1000)`,
          ),
          readiness_probe: {
            http_get: { host: "127.0.0.1", port },
            period_seconds: 1,
            failure_threshold: 40,
          },
        },
        pid: async () => Number(await (await fetch(url)).text()),
      };
    }
    const isAlive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    const expectGone = (pid: number) =>
      expect.poll(() => isAlive(pid), { timeout: 15_000 }).toBe(false);
    /** PIDs of the session's running processes. */
    async function pidsOf(session: string): Promise<number[]> {
      const view = JSON.parse(
        (await cli("session", "view", session)).stdout,
      ) as { processes: { pid?: number }[] };
      return view.processes.flatMap(({ pid }) => pid ?? []);
    }

    test("--wait returns once the readiness_probe passes, and close stops the run", async () => {
      const { app, pid } = await server();
      const processes = { once: { command: "echo done" }, api: app };
      const { exitCode, record, stderr } = await detach(processes, "-w");
      expect(exitCode, stderr).toBe(0);
      expect(record).toMatchObject({
        type: "detached_run",
        session: { label: "project" },
        processes: [
          { name: "once", state: "exited", exitCode: 0, ready: true },
          { name: "api", state: "running", ready: true },
        ],
      });

      const second = await detach(processes, "-d");
      expect(second.exitCode).toBe(1);
      expect(second.stderr).toContain("already runs once, api");

      const logs = await runCli(
        ["log", "list", "@local/project", "-q", "process:api", "--json"],
        {
          env: {
            SENTRY_CONFIG_DIR: getConfigDir(),
            SENTRY_CLI_NO_TELEMETRY: "1",
            SENTRY_AUTH_TOKEN: "",
            SENTRY_TOKEN: "",
          },
        },
      );
      expect(logs.stdout).toContain("marker undefined");

      // The session is still open, so only --once ends this.
      const kept = await cli("tail", "project", "--once");
      expect(kept.exitCode, kept.stderr).toBe(0);
      expect(kept.stdout).toContain("marker undefined");

      const running = await pid();
      expect((await cli("session", "close", "project")).exitCode).toBe(0);
      expect(isAlive(running)).toBe(false);

      const ended = await runCli(["local", "tail", "project"], {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      });
      expect(ended.exitCode, ended.stderr).toBe(0);
      expect(ended.stdout).toContain("once | done\n");
      expect(ended.stdout).toContain("api  | marker undefined\n");
      const { sessions } = JSON.parse(
        (await cli("session", "list")).stdout,
      ) as {
        sessions: unknown[];
      };
      expect(sessions).toHaveLength(1);
    }, 90_000);

    test("takes the session name as one word before -- or with --app", async () => {
      const command = await node("setInterval(() => {}, 1000)");
      const script = join(getConfigDir(), `script-${scripts}.cjs`);
      const run = async (...args: string[]) => {
        const { exitCode, stdout, stderr } = await runCli(
          ["local", "run", ...args],
          {
            env: {
              SENTRY_CONFIG_DIR: getConfigDir(),
              SENTRY_CLI_NO_TELEMETRY: "1",
              SENTRY_AUTH_TOKEN: "",
              SENTRY_TOKEN: "",
            },
          },
        );
        expect(exitCode, stderr).toBe(0);
        return { stderr, label: JSON.parse(stdout).session.label as string };
      };
      const port = String(await availablePort());
      const flags = ["--wait", "--json", "--port", port];

      const single = await run("web", ...flags, "--", process.execPath, script);
      expect(single.label).toBe("web");
      expect(single.stderr).toContain(
        `Running ${process.execPath} ${script} in session web`,
      );
      const apps = await run("apps", ...flags, "--app", `api=${command}`);
      expect(apps.label).toBe("apps");
      expect(apps.stderr).toContain("Running api in session apps");

      expect((await cli("session", "close", "web")).exitCode).toBe(0);
      expect((await cli("session", "close", "apps")).exitCode).toBe(0);
    }, 90_000);

    test("runs each app in its own folder", async () => {
      const cwd = join(getConfigDir(), "apps");
      const folders = [join(cwd, "web"), join(cwd, "services", "my api")];
      await Promise.all(
        folders.map((folder) => mkdir(folder, { recursive: true })),
      );
      const command = await node(
        'require("fs").writeFileSync("ran", ""); setInterval(() => {}, 1000)',
      );
      const port = String(await availablePort());
      const { exitCode, stderr } = await runCli(
        [
          "local",
          "run",
          "folders",
          "-d",
          "--port",
          port,
          "--app",
          `web=${command}`,
          "--app",
          `api=${command}`,
          "--app-cwd",
          "api=services/my api",
        ],
        {
          cwd,
          env: {
            SENTRY_CONFIG_DIR: getConfigDir(),
            SENTRY_CLI_NO_TELEMETRY: "1",
            SENTRY_AUTH_TOKEN: "",
            SENTRY_TOKEN: "",
          },
        },
      );
      expect(exitCode, stderr).toBe(0);
      await expect
        .poll(() => folders.map((folder) => existsSync(join(folder, "ran"))), {
          timeout: 10_000,
        })
        .toEqual([true, true]);
      expect((await cli("session", "close", "folders")).exitCode).toBe(0);
    }, 90_000);

    test("runs in a directory with a space in its name", async () => {
      const cwd = join(getConfigDir(), "my app");
      await mkdir(cwd, { recursive: true });
      const script = join(cwd, "app.cjs");
      await writeFile(script, "setInterval(() => {}, 1000)");
      const port = String(await availablePort());
      const { exitCode, stdout, stderr } = await runCli(
        ["local", "run", "-d", "--json", "--port", port, "--", "node", script],
        {
          cwd,
          env: {
            SENTRY_CONFIG_DIR: getConfigDir(),
            SENTRY_CLI_NO_TELEMETRY: "1",
            SENTRY_AUTH_TOKEN: "",
            SENTRY_TOKEN: "",
          },
        },
      );
      expect(exitCode, stderr).toBe(0);
      const { label } = JSON.parse(stdout).session;
      expect((await cli("session", "close", label)).exitCode).toBe(0);
    }, 90_000);

    // Not on Windows: the shell dies with its run there, so its PID doesn't
    // lead to the app that is left.
    test.skipIf(process.platform === "win32")(
      "a killed run leaves its apps, which close names and a new run refuses",
      async () => {
        const { app, pid } = await server();
        const { record, stderr } = await detach({ api: app }, "-w");
        const [api] = must(record, stderr).processes;
        const running = must(api?.pid);
        try {
          process.kill(must(api).runPid, "SIGKILL");
          await expectGone(must(api).runPid);

          const next = await detach({ api: app }, "-w");
          expect(next.exitCode).toBe(1);
          expect(next.stderr).toContain(`Still running: api (PID ${running})`);

          const closed = await cli("session", "close", "project");
          expect(closed.exitCode, closed.stderr).toBe(0);
          expect(closed.stderr).toContain(
            `Still running: api (PID ${running})`,
          );
          expect(closed.stderr).toContain(`kill -- -${running}`);
          expect(await pid()).toBeTypeOf("number");
          expect(await pidsOf("project")).toEqual([]);
        } finally {
          process.kill(-running, "SIGKILL");
        }
      },
      90_000,
    );

    test.skipIf(process.platform === "win32")(
      "a new run starts once the apps of a killed one are gone",
      async () => {
        const { app, pid } = await server();
        const { record, stderr } = await detach({ api: app }, "-w");
        const [api] = must(record, stderr).processes;
        const old = await pid();
        process.kill(must(api).runPid, "SIGKILL");
        process.kill(-must(api?.pid), "SIGKILL");
        await expectGone(must(api).runPid);
        await expectGone(old);

        const next = await detach({ api: app }, "-w");
        expect(next.exitCode, next.stderr).toBe(0);
        expect(await pid()).not.toBe(old);
        await cli("session", "close", "project");
      },
      90_000,
    );

    test("a failed process fails the command, and the rest runs until the daemon stops", async () => {
      const { exitCode, stderr } = await detach(
        {
          api: { command: await node("process.exit(3)") },
          web: await neverReady(),
        },
        "--wait",
      );
      expect(exitCode).toBe(1);
      expect(stderr).toContain("api exited with code 3");
      const [pid] = await pidsOf("project");
      expect(isAlive(must(pid))).toBe(true);
      await cli("daemon", "stop");
      await expectGone(must(pid));
    }, 90_000);

    test("--wait fails when a process exits before its readiness_probe passes", async () => {
      const probed = await neverReady();
      const { exitCode, stderr } = await detach(
        { api: { ...probed, command: "echo done" }, web: probed },
        "--wait",
      );
      expect(exitCode).toBe(1);
      expect(stderr).toContain("api exited with code 0 before it was ready");
      await cli("session", "close", "project");
    }, 90_000);

    test("--wait fails when an exit ends the run before all are ready", async () => {
      const { exitCode, stderr } = await detach(
        {
          once: {
            command: "echo done",
            availability: { exit_on_end: true },
          },
          web: await neverReady(),
        },
        "--wait",
      );
      expect(exitCode).toBe(1);
      expect(stderr).toContain("The run ended before web was ready");
    }, 90_000);

    test("--timeout stops the wait with exit code 124 and leaves the run going", async () => {
      const { exitCode, stderr } = await detach(
        { api: await neverReady() },
        "--wait",
        "--timeout",
        "1",
      );
      expect(exitCode).toBe(124);
      expect(stderr).toContain("waiting for api to be ready");
      expect(await pidsOf("project")).toHaveLength(1);
      await cli("session", "close", "project");
    }, 90_000);

    test("a failed process that ends the run gives its exit code", async () => {
      const { exitCode, stderr } = await detach(
        {
          api: {
            command: await node(
              'console.error("Error: no database"); process.exit(3)',
            ),
            availability: { restart: "exit_on_failure" },
          },
          web: await neverReady(),
        },
        "--wait",
      );
      expect(exitCode).toBe(3);
      expect(stderr).toContain("The run ended with code 3");
      // One error for the crash, and none for web, which the run stopped.
      const { stdout } = await cli("tail", "project", "--once", "-f", "error");
      expect(stdout).toContain("api exited with code 3: Error: no database");
      expect(stdout).not.toContain("web");
    }, 90_000);
  });

  test("close freezes capture and reconnect replays a finite archive until reset", async () => {
    const session = await createSession("archive", await availablePort());
    await ingest(session, "saved-id", "saved-before-close");
    expect((await cli("session", "close", session.id)).exitCode).toBe(0);
    const rejected = await fetch(session.ingestUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: '{}\n{"type":"event"}\n{"message":"must-not-arrive"}',
    });
    expect(rejected.status).toBe(410);
    for (let attempt = 0; attempt < 2; attempt++) {
      // oxlint-disable-next-line no-await-in-loop -- the second read checks the archive survives the first
      const archive = await fetch(session.streamUrl, {
        signal: AbortSignal.timeout(5000),
      });
      // oxlint-disable-next-line no-await-in-loop -- the second read checks the archive survives the first
      const text = await archive.text();
      expect(text).toContain("saved-before-close");
      expect(text).toContain("event: sentry.local.session");
      expect(text).toContain('"state":"retained"');
      expect(text).not.toContain("must-not-arrive");
    }
    const reset = `${session.streamUrl}/ui/reset`;
    expect((await fetch(reset, { method: "POST" })).status).toBe(204);
    const empty = await (
      await fetch(session.streamUrl, { signal: AbortSignal.timeout(5000) })
    ).text();
    expect(empty).toContain('"state":"retained"');
    expect(empty).not.toContain("saved-before-close");
    expect(
      (await listSessions(session)).find((entry) => entry.id === session.id)
        ?.state,
    ).toBe("retained");
  }, 30_000);

  test.each(
    ["stop", "restart"].flatMap((command) =>
      ["delayed", "rejected", "never", "hung"].map((mode) => ({
        command,
        mode,
      })),
    ),
  )(
    "$command handles $mode shutdown without reporting completion early",
    async ({ command, mode }) => {
      const token = "restart-fixture";
      let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
      const statePath = join(getConfigDir(), "local-control-plane.json");
      const ownerPath = join(getConfigDir(), "local-control-plane.owner");
      const server = createHttpServer((request, response) => {
        if (request.url?.endsWith("/daemon/stop")) {
          if (mode === "hung") return;
          response.statusCode = mode === "rejected" ? 401 : 202;
          response.end();
          if (mode === "delayed") {
            setImmediate(() => {
              server.close();
              server.closeAllConnections();
            });
            cleanupTimer = setTimeout(() => {
              rmSync(statePath, { force: true });
              rmSync(ownerPath, { force: true });
            }, 350);
          }
        } else {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ sessions: [] }));
        }
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected TCP address");
      const before = {
        host: "127.0.0.1",
        port: address.port,
        pid: process.pid,
        token,
        version: 1,
      };
      await writeFile(statePath, JSON.stringify(before));
      await writeFile(ownerPath, String(process.pid));
      try {
        const result = await cli("daemon", command);
        if (mode === "delayed") {
          expect(result.exitCode, result.stderr).toBe(0);
          if (command === "restart") {
            expect(JSON.parse(result.stdout)).toMatchObject({
              host: before.host,
              port: before.port,
            });
            const after = JSON.parse(await readFile(statePath, "utf8")) as {
              pid: number;
            };
            expect(after.pid).not.toBe(before.pid);
          } else {
            expect(JSON.parse(result.stdout)).toEqual({
              stopped: true,
              capturingSessions: [],
            });
            await expect(readFile(statePath, "utf8")).rejects.toMatchObject({
              code: "ENOENT",
            });
            await expect(readFile(ownerPath, "utf8")).rejects.toMatchObject({
              code: "ENOENT",
            });
          }
        } else {
          expect(result.exitCode).not.toBe(0);
          expect(result.stderr).toContain(
            mode === "rejected" ? "HTTP 401" : "Timed out",
          );
          expect(JSON.parse(await readFile(statePath, "utf8"))).toEqual(before);
        }
      } finally {
        if (cleanupTimer) clearTimeout(cleanupTimer);
        if (server.listening)
          await new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          });
        const remaining = await readFile(statePath, "utf8").catch(() => "null");
        const current = JSON.parse(remaining) as {
          pid?: number;
          token?: string;
        } | null;
        if (current?.pid === before.pid && current.token === before.token) {
          await rm(statePath, { force: true });
          await rm(ownerPath, { force: true });
        }
      }
    },
    30_000,
  );

  test("resolves a reused session name to its newest open session through the CLI", async () => {
    const port = await availablePort();
    const first = await createSession("duplicate", port);
    const second = await createSession("duplicate", port);
    for (const parts of [
      ["session", "view"],
      ["envelope", "list"],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const result = await cli(...parts, "duplicate");
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain(
        `2 open sessions share that name; using the newest, ${second.id}.`,
      );
      expect(result.stderr).toContain(`${first.id} (open, started`);
      if (parts[0] === "session")
        expect(JSON.parse(result.stdout)).toMatchObject({ id: second.id });
    }

    const refused = await cli("session", "close", "duplicate");
    expect(refused.exitCode).toBe(23);
    expect(refused.stderr).toContain(
      'Local session name "duplicate" matches more than one session.',
    );
    expect(refused.stderr).toContain(
      `Use session ID ${first.id} (open, started`,
    );
    const closed = await cli("session", "close", second.id);
    expect(closed.exitCode, closed.stderr).toBe(0);
    const remaining = await cli("session", "view", "duplicate");
    expect(remaining.exitCode, remaining.stderr).toBe(0);
    expect(remaining.stderr).not.toContain("share that name");
    expect(JSON.parse(remaining.stdout)).toMatchObject({
      id: first.id,
      state: "open",
    });
  }, 30_000);

  test("isolates sessions, queries retained telemetry and clears only one session", async () => {
    const port = await availablePort();
    const [web, worker] = await Promise.all([
      createSession("web", port),
      createSession("worker", port),
    ]);
    expect(web.id).not.toBe(worker.id);
    const statePath = join(getConfigDir(), "local-control-plane.json");
    const state = JSON.parse(await readFile(statePath, "utf8")) as {
      token: string;
      host: string;
      port: number;
    };
    if (process.platform !== "win32") {
      expect((await stat(statePath)).mode % 0o1000).toBe(0o600);
    }
    const status = await cli("daemon", "status");
    expect(status.stdout).not.toContain(state.token);
    const base = `http://${state.host}:${state.port}/_local/v1`;
    expect((await fetch(`${base}/sessions`)).status).toBe(401);

    await ingest(web, "a".repeat(32), "web event");
    await ingest(worker, "b".repeat(32), "worker event");
    const listed = await cli("envelope", "list", "web");
    expect(listed.exitCode, listed.stderr).toBe(0);
    const { envelopes } = JSON.parse(listed.stdout) as {
      envelopes: { id: string }[];
    };
    expect(envelopes).toHaveLength(1);
    const raw = await cli("envelope", "view", web.id, envelopes[0]?.id ?? "");
    expect(raw.exitCode, raw.stderr).toBe(0);
    const envelope = JSON.parse(raw.stdout) as { data: string };
    expect(Buffer.from(envelope.data, "base64").toString()).toContain(
      "web event",
    );

    const stream = await fetch(web.streamUrl, {
      signal: AbortSignal.timeout(5000),
    });
    const reader = stream.body?.getReader();
    expect(reader).toBeDefined();
    let replay = "";
    while (!replay.includes("web event")) {
      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      const chunk = await reader!.read();
      if (chunk.done) throw new Error("Stream ended before retained event");
      replay += new TextDecoder().decode(chunk.value);
    }
    expect(replay).toContain("web event");
    await reader?.cancel();
    const resetUrl = `${web.streamUrl}/ui/reset`;
    expect(
      (
        await fetch(resetUrl, {
          method: "POST",
          headers: { Origin: "https://example.com" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(resetUrl, {
          method: "POST",
          headers: { Origin: "http://localhost:5173" },
        })
      ).status,
    ).toBe(204);
    expect(JSON.parse((await cli("envelope", "list", "web")).stdout)).toEqual({
      envelopes: [],
    });
    const closed = await cli("session", "close", worker.id);
    expect(closed.exitCode, closed.stderr).toBe(0);
    expect(JSON.parse(closed.stdout)).toMatchObject({
      id: worker.id,
      state: "retained",
    });
    expect(
      JSON.parse((await cli("envelope", "list", worker.id)).stdout).envelopes,
    ).toHaveLength(1);
  }, 30_000);

  test("configures retention and grows a live session without losing history or replaying duplicates", async () => {
    const session = await createSession("limits", await availablePort(), 2);
    await ingest(session, "one", "one");
    await ingest(session, "two", "two");
    const before = JSON.parse(
      (await cli("envelope", "list", session.id)).stdout,
    ).envelopes;
    const streamUrl = new URL(session.streamUrl);
    streamUrl.searchParams.set("retention", "1");
    const response = await fetch(streamUrl, {
      signal: AbortSignal.timeout(30000),
    });
    const reader = response.body!.getReader();
    let text = "";
    async function until(marker: string) {
      while (!text.includes(marker)) {
        // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Stream closed");
        text += new TextDecoder().decode(chunk.value);
      }
    }
    try {
      await until('"message":"two"');
      const grown = await cli(
        "session",
        "retention",
        session.id,
        "--max-envelopes",
        "4",
      );
      expect(grown.exitCode, grown.stderr).toBe(0);
      expect(JSON.parse(grown.stdout)).toMatchObject({
        maxEnvelopes: 4,
        retainedEnvelopes: 2,
      });
      await until('"maxEnvelopes":4');
      await ingest(session, "three", "three");
      await ingest(session, "four", "four");
      await until('"message":"four"');
      expect(text.match(/"message":"one"/g)).toHaveLength(1);
      const after = JSON.parse(
        (await cli("envelope", "list", session.id)).stdout,
      ).envelopes;
      expect(after).toHaveLength(4);
      for (const envelope of before) expect(after).toContainEqual(envelope);
      const rejected = await cli(
        "session",
        "retention",
        session.id,
        "--max-envelopes",
        "3",
      );
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr).toContain("4 retained envelopes");
      const uiUrl = `${session.streamUrl}/ui/retention`;
      const updated = await fetch(uiUrl, {
        method: "POST",
        headers: {
          Origin: "https://local.sentry.dev",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ maxEnvelopes: 6 }),
      });
      expect(updated.status).toBe(200);
      await until('"maxEnvelopes":6');
      expect(
        JSON.parse((await cli("envelope", "list", session.id)).stdout)
          .envelopes,
      ).toHaveLength(4);
      const reset = `${session.streamUrl}/ui/reset`;
      expect((await fetch(reset, { method: "POST" })).status).toBe(204);
      expect(
        (await cli("session", "retention", session.id, "--max-envelopes", "1"))
          .exitCode,
      ).toBe(0);
      await ingest(session, "five", "five");
      await ingest(session, "six", "six");
      expect(await rawEnvelopes(session.id)).toEqual([
        expect.stringContaining("six"),
      ]);
    } finally {
      await reader.cancel();
    }
    for (const value of ["0", "1.5", "50001"]) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const invalid = await cli(
        "session",
        "create",
        "invalid",
        "--max-envelopes",
        value,
      );
      expect(invalid.exitCode).not.toBe(0);
      expect(invalid.stderr).toContain("Retention limit must be an integer");
    }
  }, 30_000);

  test("@local reads the newest session, the one named, or those --query names", async () => {
    const port = await availablePort();
    const now = Date.now() / 1000;
    const sessions: Awaited<ReturnType<typeof createSession>>[] = [];
    for (const [index, label] of ["api", "web"].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- `web` must be the newest session
      const session = await createSession(label, port);
      sessions.push(session);
      // oxlint-disable-next-line no-await-in-loop -- sends to the session just created
      const response = await fetch(session.ingestUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: [
          {},
          { type: "transaction" },
          {
            event_id: String(index).repeat(32),
            transaction: `GET /${label}`,
            start_timestamp: now - 10 + index,
            timestamp: now - 9 + index,
            contexts: {
              trace: {
                trace_id: String(index + 1).repeat(32),
                span_id: String(index + 1).repeat(16),
              },
            },
          },
          { type: "log" },
          {
            items: [
              {
                trace_id: String(index + 1).repeat(32),
                timestamp: now - 9 + index,
                level: "error",
                body: `log of ${label}`,
              },
            ],
          },
        ]
          .map((value) => JSON.stringify(value))
          .join("\n"),
      });
      expect(response.status).toBe(200);
    }
    const run = (...args: string[]) =>
      runCli(args, {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      });
    const rows = async (...args: string[]) => {
      const result = await run(...args, "--json");
      expect(result.exitCode, result.stderr).toBe(0);
      return (JSON.parse(result.stdout) as { data: Record<string, string>[] })
        .data;
    };
    const list = async (...args: string[]) =>
      (await rows("trace", "list", ...args)).map((row) => row["transaction"]);
    expect(await list("@local/")).toEqual(["GET /web"]);
    expect(await list("@local/api")).toEqual(["GET /api"]);
    expect(
      await list("@local/", "--query", "project:api OR project:web"),
    ).toEqual(["GET /web", "GET /api"]);

    const traceId = "1".repeat(32);
    for (const target of [`@local/${traceId}`, `@local/api/${traceId}`]) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const viewed = await run("trace", "view", target);
      expect(viewed.exitCode, viewed.stderr).toBe(0);
      expect(viewed.stdout).toContain("GET /api");
    }

    const logList = async (...args: string[]) =>
      (await rows("log", "list", ...args)).map((row) => row["message"]);
    expect(await logList("@local/")).toEqual(["log of web"]);
    expect(await logList("@local/api")).toEqual(["log of api"]);
    expect(await logList(`@local/${traceId}`)).toEqual(["log of api"]);
    const [log] = await rows("log", "list", "@local/api");
    const spanId = "1".repeat(16);
    for (const [command, expected] of [
      [["log", "view", `@local/${log?.["sentry.item_id"]}`], "log of api"],
      [["trace", "logs", `@local/${traceId}`], "log of api"],
      [["span", "list", "@local/", "--json"], "GET /web"],
      [["span", "list", `@local/${traceId}`], "GET /api"],
      [["span", "view", `@local/${traceId}`, spanId], "GET /api"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const result = await run(...command);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain(expected);
      expect(result.stdout).not.toContain("https://");
    }

    const eventId = "e".repeat(32);
    await ingest(at(sessions, 0), eventId, "error of api");
    const errors = await rows(
      "explore",
      "@local/api",
      "-F",
      "id",
      "-F",
      "title",
    );
    expect(errors).toEqual([{ id: eventId, title: "error of api" }]);
    for (const target of [`@local/${eventId}`, `@local/api/${eventId}`]) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const viewed = await run("event", "view", target);
      expect(viewed.exitCode, viewed.stderr).toBe(0);
      expect(viewed.stdout).toContain(eventId);
    }

    // `local` is a real organization, so it needs a login.
    const real = await run("trace", "list", "local/web");
    expect(real.exitCode).not.toBe(0);
    expect(real.stderr).toContain("Not authenticated");
  }, 90_000);

  test("@local groups the errors an app throws into issues", async () => {
    const script = join(getConfigDir(), "app.cjs");
    await writeFile(
      script,
      `const Sentry = require(${JSON.stringify(sentryNodePath)});
      Sentry.init({ dsn: process.env.SENTRY_DSN, spotlight: process.env.SENTRY_SPOTLIGHT });
      function pay(order) { return order.card.number; }
      function reserve(id) { throw new RangeError("item " + id + " is out of stock"); }
      // The latest event names its issue. Events of the same millisecond count
      // in the order they arrive, which can differ from the order sent.
      let time = Date.now() / 1000;
      function capture(error) {
        const timestamp = (time += 0.001);
        Sentry.captureException(error, (scope) =>
          scope.addEventProcessor((event) => ({ ...event, timestamp })));
      }
      for (const id of [1001, 1002, 1003]) {
        try { pay({}); } catch (error) { capture(error); }
        if (id === 1003) continue;
        try { reserve(id); } catch (error) { capture(error); }
      }
      Sentry.flush(5000);`,
    );
    const env = {
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_AUTH_TOKEN: "",
      SENTRY_TOKEN: "",
      SENTRY_DSN: "",
    };
    const captured = await runCli(
      [
        "local",
        "run",
        "--session",
        "shop",
        "--port",
        String(await availablePort()),
        "--",
        process.execPath,
        script,
      ],
      { env },
    );
    expect(captured.exitCode, captured.stderr).toBe(0);

    const run = async (...args: string[]) => {
      const result = await runCli(args, { env });
      expect(result.exitCode, result.stderr).toBe(0);
      // Hints go to stderr when stdout is not a terminal.
      return `${result.stdout}${args.includes("--json") ? "" : result.stderr}`;
    };
    const listed = JSON.parse(
      await run("issue", "list", "@local/shop", "--sort", "freq", "--json"),
    ) as { data: { id: string; title: string; count: string }[] };
    expect(listed.data).toMatchObject([
      { title: expect.stringContaining("TypeError: "), count: "3" },
      { title: "RangeError: item 1002 is out of stock", count: "2" },
    ]);

    const table = await run("issue", "list", "@local/shop");
    const range = at(listed.data, 1);
    expect(table).toContain(`@local/${range.id}`);
    expect(table).toContain("can differ from Sentry's");
    const viewed = await run("issue", "view", `@local/${range.id}`);
    expect(viewed).toContain("RangeError: item 1002 is out of stock");
    expect(viewed).toContain(`sentry issue events @local/${range.id}`);
    expect(viewed).toContain("can differ from Sentry's");
    // Rows of the details table: a stack frame may have a `/Users/` path.
    expect(viewed).toMatch(/│ Events\b/);
    expect(viewed).not.toMatch(/https:\/\/|│ Users\b/);
    // Its page is the viewer, on the session that has it.
    const { permalink } = JSON.parse(
      await run("issue", "view", `@local/${range.id}`, "--json"),
    ) as { permalink: string };
    const page = await fetch(permalink, { redirect: "manual" });
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toMatch(/[?&]session=/);
    const session = new URL(
      page.headers.get("location") ?? "",
    ).searchParams.get("session");
    const several = await run("issue", "list", `@local/${session},${session}`);
    expect(several).toContain(`@local/${range.id}`);
    expect(several).not.toContain("ALIAS");
    const events = await run("issue", "events", `@local/shop/${range.id}`);
    expect(events).toContain("item 1001 is out of stock");
    expect(events).toContain("sentry event view @local/<EVENT_ID>");

    const frequent = await run("issue", "view", "@local/@most_frequent");
    expect(frequent).toContain("TypeError: ");
    const latest = await run("event", "view", "@local/shop/@latest");
    expect(latest).toContain("TypeError: ");
  }, 90_000);

  test("@local never asks Sentry for what Local can't show", async () => {
    await createSession("web", await availablePort());
    const requests: string[] = [];
    const sentry = createHttpServer((req, res) => {
      requests.push(req.url ?? "");
      res.writeHead(404).end("{}");
    });
    await new Promise<void>((resolve) =>
      sentry.listen(0, "127.0.0.1", resolve),
    );
    const { port } = sentry.address() as AddressInfo;
    const sentryEnv = {
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_AUTH_TOKEN: "real-token",
      SENTRY_URL: `http://127.0.0.1:${port}`,
    };
    const run = (...args: string[]) => runCli(args, { env: sentryEnv });
    try {
      for (const command of [
        ["issue", "resolve", "@local/123456789012"],
        ["issue", "explain", "@local/@latest"],
        ["project", "delete", "@local/web", "--yes"],
        ["org", "view", "@local"],
        ["team", "list", "--org", "@local"],
        ["api", "organizations/@local/issues/"],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
        const refused = await run(...command);
        expect(refused.exitCode, command.join(" ")).not.toBe(0);
        expect(refused.stderr).toContain("is not available on Sentry Local");
      }
      const id = "ab".repeat(16);
      const missing = await run("event", "view", `@local/web/${id}`);
      expect(missing.stderr).toContain("not found in @local/web");
      const anywhere = await run("event", "view", `@local/${id}`);
      expect(anywhere.stderr).toContain("explore @local/<session>");
      const noId = await run("event", "view", "@local/web");
      expect(noId.stderr).toContain("found no errors in session 'web'");
      const noIssue = await run("issue", "view", "@local/123456789012");
      expect(noIssue.stderr).toContain("not found in Sentry Local");
      const shortId = await run("issue", "view", "@local/WEB-1");
      expect(shortId.stderr).toContain("sentry issue list @local/<session>");
      const noErrors = await run("issue", "view", "@local/@latest");
      expect(noErrors.stderr).toContain("found no errors");

      // No PATH, so the CLI finds no browser to open and prints the link.
      const env = { ...sentryEnv, PATH: "" };
      for (const command of [
        ["trace", "view", `@local/${id}`],
        ["trace", "logs", `@local/${id}`],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
        const { exitCode, stdout } = await runCli([...command, "--web"], {
          env,
        });
        expect(exitCode).toBe(0);
        expect(stdout).toMatch(
          /:\d+\/organizations\/@local\/explore\/traces\//,
        );
      }
      expect(requests).toEqual([]);
    } finally {
      sentry.close();
    }
  }, 90_000);

  test("views telemetry using quoted and split multi-word session names", async () => {
    await createSession("web", await availablePort());
    // An older CLI can have created one; new names look like slugs.
    const { host, port, token } = JSON.parse(
      await readFile(join(getConfigDir(), "local-control-plane.json"), "utf8"),
    ) as { host: string; port: number; token: string };
    const created = await fetch(`http://${host}:${port}/_local/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ cwd: getConfigDir(), label: "My App" }),
    });
    expect(created.ok).toBe(true);
    const session = (await created.json()) as Session;
    const eventId = "d".repeat(32);
    await ingest(session, eventId, "multi-word session event");
    const listed = await cli("envelope", "list", "My App");
    expect(listed.exitCode, listed.stderr).toBe(0);
    const { envelopes } = JSON.parse(listed.stdout) as {
      envelopes: { id: string }[];
    };
    const envelopeId = must(envelopes[0]?.id, "a listed envelope");
    for (const parts of [["My App"], ["My", "App"]]) {
      // oxlint-disable-next-line no-await-in-loop -- CLI runs share one config directory and daemon
      const raw = await cli("envelope", "view", ...parts, envelopeId);
      expect(raw.exitCode, raw.stderr).toBe(0);
      const envelope = JSON.parse(raw.stdout) as { data: string };
      expect(Buffer.from(envelope.data, "base64").toString()).toContain(
        "multi-word session event",
      );
    }
    const missingId = await cli("envelope", "view", session.id);
    expect(missingId.exitCode).not.toBe(0);
    expect(missingId.stderr).toContain("Provide a session and envelope ID");
  }, 30_000);

  test("retains a wrapped application's session and injects scoped SDK URLs", async () => {
    const port = await availablePort();
    const script = join(getConfigDir(), "app.cjs");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      script,
      `const url = process.env.SENTRY_SPOTLIGHT;
      // The app's own port; browser code gets the session's URL.
      if (!process.env.VITE_SENTRY_SPOTLIGHT.includes('/process/')) process.exit(2);
      fetch(url, {method:'POST', headers:{'Content-Type':'application/x-sentry-envelope'},
      body:'{"event_id":"${"c".repeat(32)}"}\\n{"type":"event"}\\n{"message":"wrapped app"}'})
      .then(async r => {const b = await r.json(); if (r.status !== 200 || b.id !== '${"c".repeat(32)}') process.exitCode=3; console.error('app completed');})
      .catch(() => {process.exitCode=4;});`,
    );
    const result = await runCli(
      [
        "local",
        "run",
        "--session",
        "wrapped",
        "--max-envelopes",
        "1000",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--format",
        "json",
        "--",
        process.execPath,
        script,
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(appLines(result.stdout)).toContain("app completed");
    expect(result.stderr).not.toContain("app completed");
    expect(result.stdout).toContain("wrapped app");
    const listed = await cli("session", "list");
    expect(JSON.parse(listed.stdout)).toMatchObject({
      sessions: [{ label: "wrapped", state: "retained", maxEnvelopes: 1000 }],
    });
    expect(await rawEnvelopes("wrapped")).toContainEqual(
      expect.stringContaining("wrapped app"),
    );
  }, 30_000);

  test("joins an open session and reaches an app that reads only SENTRY_DSN", async () => {
    const port = await availablePort();
    const session = await createSession("shared", port);
    // As Go, Rust, and Elixir SDKs do.
    const app = join(getConfigDir(), "dsn-app.cjs");
    await writeFile(
      app,
      `const dsn = new URL(process.env.SENTRY_DSN);
const path = dsn.pathname.replace(/\\/0$/, "");
fetch(dsn.origin + path + "/api/0/envelope/", {
  method: "POST",
  headers: { "Content-Type": "application/x-sentry-envelope" },
  body: '{"event_id":"${"d".repeat(32)}"}\\n{"type":"event"}\\n{"message":"dsn only app"}',
}).then((r) => { if (r.status !== 200) process.exitCode = 3; });
`,
    );
    const result = await runCli(
      [
        "local",
        "run",
        "--session",
        "shared",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--",
        process.execPath,
        app,
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
          SENTRY_DSN: "",
        },
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      `Joining open session shared (${session.id})`,
    );
    expect(result.stderr).toContain(
      "SENTRY_SPOTLIGHT and SENTRY_DSN configured",
    );
    // The run joined the session `session create` made, so it stays open.
    expect(JSON.parse((await cli("session", "list")).stdout)).toMatchObject({
      sessions: [{ id: session.id, label: "shared", state: "open" }],
    });
    expect(await rawEnvelopes("shared")).toEqual([
      expect.stringContaining("dsn only app"),
    ]);
  }, 30_000);

  test.each([[], ["--host", "0.0.0.0"]])(
    "takes events that a page on another origin sends to its run's URLs (%s %s)",
    async (...flags: string[]) => {
      const app = join(getConfigDir(), "page.cjs");
      // What an SDK in a page at https://myapp.local sends: with a DSN, a plain
      // POST; with `spotlightBrowserIntegration`, one after a preflight.
      await writeFile(
        app,
        `const { SENTRY_DSN, VITE_SENTRY_SPOTLIGHT } = process.env;
const Origin = "https://myapp.local";
const event = (message) => '{}\\n{"type":"event"}\\n' + JSON.stringify({ message });
const dsn = SENTRY_DSN.replace("key@", "").replace(/\\/0$/, "/api/0/envelope/");
const send = async (url, method, headers, body) => {
  const { status, headers: answered } = await fetch(url, { method, headers: { Origin, ...headers }, body });
  return [status, answered.get("access-control-allow-origin")];
};
(async () => {
  const plain = { "Content-Type": "text/plain" };
  console.log(JSON.stringify({
    dsn: await send(dsn, "POST", plain, event("by DSN")),
    preflight: await send(VITE_SENTRY_SPOTLIGHT, "OPTIONS", { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" }),
    url: await send(VITE_SENTRY_SPOTLIGHT, "POST", { "Content-Type": "application/x-sentry-envelope" }, event("by URL")),
    guessed: await send(new URL("/stream", VITE_SENTRY_SPOTLIGHT), "POST", plain, event("guessed")),
    read: await send(VITE_SENTRY_SPOTLIGHT, "GET"),
  }));
})();`,
      );
      const port = String(await availablePort());
      const result = await runCli(
        ["local", "run", "--port", port, ...flags, "--", process.execPath, app],
        {
          env: {
            SENTRY_CONFIG_DIR: getConfigDir(),
            SENTRY_CLI_NO_TELEMETRY: "1",
            SENTRY_DSN: "",
          },
        },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      const sent = /^\{"dsn".*$/m.exec(result.stdout)?.[0] ?? "{}";
      const taken = "https://myapp.local";
      expect(JSON.parse(sent)).toEqual({
        dsn: [200, taken],
        preflight: [204, taken],
        url: [200, taken],
        guessed: [403, null],
        // `run --host` serves no events at all.
        read: [flags.length > 0 ? 404 : 403, null],
      });
      expect(result.stderr).toContain("by DSN");
      expect(result.stderr).toContain("by URL");
      expect(result.stderr).not.toContain("guessed");
    },
    30_000,
  );

  test("leaves no session behind when the app cannot start", async () => {
    const result = await runCli(
      [
        "local",
        "run",
        "--session",
        "broken",
        "--host",
        "127.0.0.1",
        "--port",
        String(await availablePort()),
        "--",
        join(getConfigDir(), "missing-program"),
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse((await cli("session", "list")).stdout)).toEqual({
      sessions: [],
    });
  }, 30_000);

  test("a killed run does not hold its session open for later runs", async () => {
    const dir = getConfigDir();
    const pidFile = join(dir, "held-app.pid");
    const script = join(dir, "held-app.cjs");
    await writeFile(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);
`,
    );
    const port = await availablePort();
    const { getCliCommand } = await import("../fixture.js");
    const [executable, ...prefix] = getCliCommand();
    if (!executable) throw new Error("Missing CLI executable");
    const run = spawn(
      executable,
      [
        ...prefix,
        "local",
        "run",
        "--session",
        "held",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--",
        process.execPath,
        script,
      ],
      {
        cwd: join(import.meta.dirname, "../.."),
        detached: true,
        env: {
          ...process.env,
          SENTRY_CONFIG_DIR: dir,
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
        stdio: "ignore",
      },
    );
    const closed = new Promise((resolve) => run.once("close", resolve));
    const sessions = async () =>
      (
        JSON.parse((await cli("session", "list")).stdout) as {
          sessions: { id: string; label: string; state: string }[];
        }
      ).sessions.filter((session) => session.label === "held");
    try {
      await expect
        .poll(() => readFile(pidFile, "utf8").catch(() => ""), {
          timeout: 15_000,
        })
        .not.toBe("");
      const [held] = await sessions();
      expect(held).toMatchObject({ state: "open" });
      // Like a closed terminal tab or an OOM kill: the run gets no chance to
      // release its session. Only the CLI's own pid is signalled.
      run.kill("SIGKILL");
      await closed;
      // The daemon waits a short grace for the run's stream to reconnect.
      await expect
        .poll(async () => (await sessions()).map((session) => session.state), {
          interval: 1000,
          timeout: 30_000,
        })
        .toEqual(["retained"]);
    } finally {
      run.kill("SIGKILL");
      const pid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
      if (pid > 0) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // The app already exited.
        }
      }
    }
  }, 90_000);

  test("captures telemetry from the real Sentry Node SDK through the injected URL", async () => {
    const port = await availablePort();
    const result = await runCli(
      [
        "local",
        "run",
        "--session",
        "sdk",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--format",
        "json",
        "--",
        process.execPath,
        "--input-type=module",
        "-e",
        `import * as Sentry from '@sentry/node';
        Sentry.init({tracesSampleRate: 1});
        const id = Sentry.captureException(new Error('Local real SDK event'));
        console.error('SDK_EVENT:' + id);
        await Sentry.flush(2000);
        await new Promise(resolve => setTimeout(resolve, 500));
        await Sentry.close(1000);`,
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
          SENTRY_DSN: "",
        },
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const eventId = appLines(result.stdout)
      .map((line) => line.match(/^SDK_EVENT:([a-f0-9]{32})$/)?.[1])
      .find(Boolean);
    expect(eventId, result.stdout).toBeDefined();
    expect(result.stdout).toContain("Local real SDK event");
    expect(result.stderr).toContain("configured for session");
    expect(result.stderr).toContain("session view");
    const sent = (await rawEnvelopes("sdk")).join("\n");
    expect(sent).toContain(eventId);
    expect(sent).toContain("Local real SDK event");
  }, 30_000);

  test("recovers an expired incomplete owner and preserves live singleton ownership", async () => {
    const owner = join(getConfigDir(), "local-control-plane.owner");
    await writeFile(owner, "");
    const expired = new Date(Date.now() - 6000);
    await utimes(owner, expired, expired);
    const first = await createSession("reclaimed-owner", await availablePort());
    const pid = await readFile(owner, "utf8");
    expect(Number(pid)).toBeGreaterThan(0);
    await createSession("same-owner", await availablePort());
    expect(await readFile(owner, "utf8")).toBe(pid);
    await ingest(first, "owner-recovery", "recovered receiver");
    expect(await rawEnvelopes(first.id)).toEqual([
      expect.stringContaining("recovered receiver"),
    ]);
    await cli("daemon", "stop");
    await expect(readFile(owner, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 30000);

  test("attaches to a foreground daemon that owns startup before discovery is published", async () => {
    const { spawn } = await import("node:child_process");
    const { getCliCommand } = await import("../fixture.js");
    const reserve = createServer();
    await new Promise<void>((resolve) =>
      reserve.listen(0, "127.0.0.1", resolve),
    );
    const address = reserve.address();
    if (!address || typeof address === "string")
      throw new Error("Expected TCP address");
    const [executable, ...prefix] = getCliCommand();
    if (!executable) throw new Error("Missing CLI executable");
    const foreground = spawn(
      executable,
      [
        ...prefix,
        "local",
        "daemon",
        "start",
        "--foreground",
        "--host",
        "127.0.0.1",
        "--port",
        String(address.port),
      ],
      {
        cwd: join(import.meta.dirname, "../.."),
        env: {
          ...process.env,
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    foreground.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const closed = new Promise<void>((resolve, reject) => {
      foreground.once("close", () => resolve());
      foreground.once("error", reject);
    });
    let pending: ReturnType<typeof cli> | undefined;
    try {
      const owner = join(getConfigDir(), "local-control-plane.owner");
      await expect
        .poll(
          async () => Number(await readFile(owner, "utf8").catch(() => "0")),
          { timeout: 10000 },
        )
        .toBe(foreground.pid);
      await expect(
        readFile(join(getConfigDir(), "local-control-plane.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
      pending = cli(
        "session",
        "create",
        "foreground-race",
        "--host",
        "127.0.0.1",
        "--port",
        String(address.port),
      );
      // Keep foreground startup inside the real listener retry window while the client joins it.
      await sleep(6500);
      await new Promise<void>((resolve) => reserve.close(() => resolve()));
      const result = await pending;
      expect(result.exitCode, result.stderr).toBe(0);
      const session = JSON.parse(result.stdout) as Session;
      const state = JSON.parse(
        await readFile(
          join(getConfigDir(), "local-control-plane.json"),
          "utf8",
        ),
      ) as { pid: number };
      expect(state.pid, stderr).toBe(foreground.pid);
      await ingest(session, "foreground-owner", "foreground capture");
      expect(await rawEnvelopes(session.id)).toEqual([
        expect.stringContaining("foreground capture"),
      ]);
    } finally {
      reserve.close();
      await cli("daemon", "stop");
      foreground.kill("SIGTERM");
      await closed;
      await pending;
    }
  }, 30000);

  test("waits for the port retry window during concurrent daemon startup", async () => {
    const server = createSilentServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a TCP address");
    const pending = Promise.allSettled([
      createSession("retry-a", address.port),
      createSession("retry-b", address.port),
    ]);
    try {
      await sleep(6500);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const results = await pending;
      if (results.some((result) => result.status === "rejected"))
        await sleep(5000);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      expect(
        JSON.parse((await cli("session", "list")).stdout).sessions,
      ).toHaveLength(2);
    } finally {
      server.close();
    }
  }, 30_000);

  test("reports a failed daemon startup without leaving an owner or late listener", async () => {
    const server = createSilentServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a TCP address");
    try {
      const result = await cli(
        "daemon",
        "start",
        "--host",
        "127.0.0.1",
        "--port",
        String(address.port),
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(`Port ${address.port} is already in use`);
      await Promise.all(
        ["local-control-plane.owner", "local-control-plane.lock"].map(
          async (filename) => {
            await expect(
              readFile(join(getConfigDir(), filename), "utf8"),
            ).rejects.toMatchObject({ code: "ENOENT" });
          },
        ),
      );
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await sleep(1000);
      expect(JSON.parse((await cli("daemon", "status")).stdout)).toEqual({
        daemon: null,
      });
    } finally {
      server.close();
    }
  }, 30_000);

  test("captures into a session when --port is the daemon's own", async () => {
    const port = await availablePort();
    await createSession("managed", port);
    const result = await runCli(
      [
        "local",
        "run",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--",
        process.execPath,
        "-e",
        "console.log(process.env.VITE_SENTRY_SPOTLIGHT)",
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
        },
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      new RegExp(`:${port}/stream/[\\w-]+/process/`),
    );
    expect(result.stderr).toContain("See its events later with");
  }, 30_000);

  test("rejects a non-loopback daemon --host as a bad argument", async () => {
    for (const args of [
      ["daemon", "start", "--host", "0.0.0.0"],
      ["daemon", "start", "--foreground", "--host", "0.0.0.0"],
      ["session", "create", "app", "--host", "0.0.0.0"],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one CLI process at a time
      const result = await cli(...args);
      // Stricli exits -4: 252 on POSIX, 4294967292 on Windows.
      expect(result.exitCode % 256, result.stderr).toBe(252);
      expect(result.stderr).toContain("listens only on loopback");
    }
  }, 30_000);

  test("ignores a self-hosted .sentryclirc URL, which only local run passes on", async () => {
    const project = join(getConfigDir(), "project");
    await mkdir(project, { recursive: true });
    await writeFile(
      join(project, ".sentryclirc"),
      "[defaults]\nurl=https://sentry.example.com\n",
    );
    const env = {
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_AUTH_TOKEN: "",
      SENTRY_TOKEN: "",
    };
    const status = await runCli(["local", "daemon", "status", "--json"], {
      cwd: project,
      env,
    });
    expect(status.exitCode, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toEqual({ daemon: null });
    // `local run` hands its environment, with that URL, to the app.
    const run = await runCli(["local", "run", "--port", "0", "--", "true"], {
      cwd: project,
      env,
    });
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("sentry.example.com");
  }, 30_000);

  test("stop names the sessions still capturing, and their run stops waiting for the daemon", async () => {
    const { spawn } = await import("node:child_process");
    const { getCliCommand } = await import("../fixture.js");
    const dir = getConfigDir();
    const ready = join(dir, "app-ready");
    const script = join(dir, "long-app.cjs");
    // Ends by itself so a run that the test kills never leaves it behind.
    await writeFile(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "");
setTimeout(() => {}, 20000);`,
    );
    const [executable, ...prefix] = getCliCommand();
    if (!executable) throw new Error("Missing CLI executable");
    const run = spawn(
      executable,
      [
        ...prefix,
        "local",
        "run",
        "--session",
        "capturing",
        "--host",
        "127.0.0.1",
        "--port",
        String(await availablePort()),
        "--",
        process.execPath,
        script,
      ],
      {
        cwd: join(import.meta.dirname, "../.."),
        env: {
          ...process.env,
          SENTRY_CONFIG_DIR: dir,
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stderr = "";
    run.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    run.stdout.resume();
    const closed = new Promise<void>((resolve, reject) => {
      run.once("close", () => resolve());
      run.once("error", reject);
    });
    try {
      await expect
        .poll(() => stat(ready).then(Boolean, () => false), {
          timeout: 15_000,
        })
        .toBe(true);
      const stopped = await cli("daemon", "stop");
      expect(stopped.exitCode, stopped.stderr).toBe(0);
      expect(JSON.parse(stopped.stdout)).toMatchObject({
        stopped: true,
        capturingSessions: [{ label: "capturing" }],
      });
      expect(stopped.stderr).toContain("1 session was still capturing");
      await expect
        .poll(() => stderr, { timeout: 10_000 })
        .toContain(
          "The Local daemon stopped or restarted, so this session is no longer capturing",
        );
      // The app keeps running; only the event tail stops.
      expect(run.exitCode, stderr).toBeNull();
      expect(stderr).not.toContain("reconnecting in 2s");
    } finally {
      run.kill("SIGTERM");
      await closed;
    }
  }, 30_000);

  test("restarts on the configured port and preserves singleton discovery", async () => {
    const port = await availablePort();
    const session = await createSession("restart", port);
    const result = await cli("daemon", "restart");
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      `Restarted the Local daemon while 1 session was still capturing: restart (${session.id})`,
    );
    expect(JSON.parse(result.stdout)).toMatchObject({
      host: "127.0.0.1",
      port,
    });
    await sleep(100);
    expect((await cli("daemon", "status")).exitCode).toBe(0);
  }, 30_000);
});

describe("Local foreground commands", () => {
  /** `local run` on 127.0.0.1:`port` with a child that prints a marker. */
  async function runMarkerApp(port: number) {
    return await runCli(
      [
        "local",
        "run",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--",
        process.execPath,
        "-e",
        'console.log("child-ran")',
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );
  }

  test("run --port 0 binds an OS-assigned port and runs the app", async () => {
    const result = await runMarkerApp(0);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("child-ran");
  }, 30000);

  test("run binds a free port that fetch refuses to dial", async () => {
    const port = await freeFetchBlockedPort();
    if (port === undefined) return;
    const result = await runMarkerApp(port);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("child-ran");
  }, 30000);

  test("run rejects a held port that fetch refuses to dial", async () => {
    const port = await freeFetchBlockedPort();
    if (port === undefined) return;
    const holder = createSilentServer();
    await new Promise<void>((resolve, reject) => {
      holder.once("error", reject);
      holder.listen(port, "127.0.0.1", resolve);
    });
    try {
      const result = await runMarkerApp(port);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).not.toContain("child-ran");
      expect(result.stderr).toContain(`Port ${port} is already in use`);
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  }, 30000);

  test.each(["bin", "node_modules/.bin"])(
    "runs a batch-file command from %s on PATH with its arguments intact",
    async (binPath) => {
      // CLI-3T4: on Windows `print-args` is a .cmd file found by bare name,
      // where spawn alone fails with ENOENT (no PATHEXT) or EINVAL
      // (CVE-2024-27980). The arguments must reach the program unchanged and
      // none of them may run as a cmd.exe command (BatBadBut).
      const dir = getConfigDir();
      const binDir = join(dir, ...binPath.split("/"));
      await mkdir(binDir, { recursive: true });
      const printArgs = join(dir, "print-args.cjs");
      await writeFile(
        printArgs,
        "console.log(JSON.stringify(process.argv.slice(2)));",
      );
      const command = join(binDir, "print-args");
      if (process.platform === "win32") {
        await writeFile(
          `${command}.cmd`,
          `@"${process.execPath}" "${printArgs}" %*\r\n`,
        );
      } else {
        await writeFile(
          command,
          `#!/bin/sh\nexec "${process.execPath}" "${printArgs}" "$@"\n`,
        );
        await chmod(command, 0o755);
      }
      const pathKey =
        Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ??
        "PATH";
      const args = [
        "a b",
        "x&y",
        'say "hi"',
        'say "a&b"',
        'x"&echo INJECTED&"',
        "100%",
        "%PATH%",
        "a^b",
      ];
      const result = await runCli(
        [
          "local",
          "run",
          "--host",
          "127.0.0.1",
          "--port",
          String(await availablePort()),
          "--",
          "print-args",
          ...args,
        ],
        {
          env: {
            SENTRY_CONFIG_DIR: dir,
            SENTRY_CLI_NO_TELEMETRY: "1",
            [pathKey]: `${binDir}${delimiter}${process.env[pathKey] ?? ""}`,
          },
        },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain(JSON.stringify(args));
      const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/);
      expect(lines.map((line) => line.trim())).not.toContain("INJECTED");
    },
    30000,
  );

  /**
   * An app that counts its SIGINTs in `count` and writes its pid next to it,
   * then dies from SIGINT half a second after the first one, which leaves
   * time for a duplicate to arrive.
   */
  async function sigintCountingApp() {
    const dir = getConfigDir();
    const count = join(dir, "sigint-count");
    const pidFile = join(dir, "sigint-app.pid");
    const script = join(dir, "sigint-app.cjs");
    await writeFile(
      script,
      `const fs = require("node:fs");
let n = 0;
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
fs.writeFileSync(${JSON.stringify(count)}, "0");
process.on("SIGINT", () => {
  fs.writeFileSync(${JSON.stringify(count)}, String(++n));
  if (n === 1) setTimeout(() => { process.removeAllListeners("SIGINT"); process.kill(process.pid, "SIGINT"); }, 500);
});
setInterval(() => {}, 1000);
`,
    );
    const { getCliCommand } = await import("../fixture.js");
    const command = [
      ...getCliCommand(),
      "local",
      "run",
      "--host",
      "127.0.0.1",
      "--port",
      String(await availablePort()),
      "--",
      process.execPath,
      script,
    ];
    const env = {
      ...process.env,
      SENTRY_CONFIG_DIR: dir,
      SENTRY_CLI_NO_TELEMETRY: "1",
    };
    /** Kill the app if it outlived the CLI, and say whether it had. */
    const killOrphan = async () => {
      const pid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
      if (pid <= 0) return false;
      try {
        process.kill(pid, "SIGKILL");
        return true;
      } catch {
        return false;
      }
    };
    return { command, env, count, killOrphan };
  }

  test.skipIf(process.platform === "win32")(
    "passes a SIGINT sent only to the CLI on to the app once and exits like the app",
    async () => {
      const app = await sigintCountingApp();
      const [executable, ...args] = app.command;
      if (!executable) throw new Error("Missing CLI executable");
      // Detached: its own session with no terminal, so a Ctrl-C in the
      // terminal running the tests can't reach the app.
      const cli = spawn(executable, args, {
        cwd: join(import.meta.dirname, "../.."),
        detached: true,
        env: app.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      cli.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      cli.stdout.resume();
      const closed = new Promise<number | null>((resolve, reject) => {
        cli.once("close", (code) => resolve(code));
        cli.once("error", reject);
      });
      try {
        await expect
          .poll(() => readFile(app.count, "utf8").catch(() => ""), {
            timeout: 15000,
          })
          .toBe("0");
        // Only the CLI's own pid, never its process group.
        cli.kill("SIGINT");
        expect(await closed, stderr).toBe(130);
        expect(await readFile(app.count, "utf8")).toBe("1");
        expect(stderr).not.toContain("Error:");
      } finally {
        cli.kill("SIGKILL");
        await app.killOrphan();
      }
    },
    30000,
  );

  // On a terminal the app is in the foreground process group with the CLI,
  // so Ctrl-C reaches both, while `kill -INT <cli pid>` reaches only the CLI.
  const hasPython =
    process.platform !== "win32" &&
    spawnSync("python3", ["--version"]).status === 0;
  test.skipIf(!hasPython).each([
    ["Ctrl-C in the terminal", "ctrl-c"],
    ["a SIGINT sent only to the CLI", "kill"],
  ])(
    "on a terminal, %s stops the app with one SIGINT",
    async (_name, mode) => {
      const app = await sigintCountingApp();
      let stdout: string;
      let orphaned: boolean;
      try {
        ({ stdout } = await promisify(execFile)(
          "python3",
          [
            join(import.meta.dirname, "../fixtures/pty-interrupt.py"),
            app.count,
            mode,
            ...app.command,
          ],
          { cwd: join(import.meta.dirname, "../.."), env: app.env },
        ));
      } finally {
        orphaned = await app.killOrphan();
      }
      expect(orphaned, "the app outlived the CLI").toBe(false);
      expect(JSON.parse(stdout)).toEqual({ exitCode: 130 });
      expect(await readFile(app.count, "utf8")).toBe("1");
    },
    60000,
  );

  test("verifies a trace that two runs in one session send between them", async () => {
    const port = await availablePort();
    const session = await createSession("checkout", port);
    const traceId = "4c79f60c11214eb38604f4ae0781bfb2";
    const started = (name: string) => join(getConfigDir(), `${name}.started`);
    /**
     * A stand-in app that sends one transaction, then waits to be stopped.
     * A run ignores what arrived before it started, so each app first waits
     * until the other run has started its app too.
     */
    const app = async (
      name: string,
      other: string,
      sdk: string,
      payload: object,
    ) => {
      const script = join(getConfigDir(), `${name}.cjs`);
      const body = [
        JSON.stringify({ sdk: { name: sdk } }),
        JSON.stringify({ type: "transaction" }),
        JSON.stringify(payload),
      ].join("\n");
      await writeFile(
        script,
        `const { existsSync, writeFileSync } = require("node:fs");
writeFileSync(${JSON.stringify(started(name))}, "");
const waiting = setInterval(() => {
  if (!existsSync(${JSON.stringify(started(other))})) return;
  clearInterval(waiting);
  fetch(process.env.SENTRY_SPOTLIGHT, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: ${JSON.stringify(body)},
  }).then((r) => { if (r.status !== 200) process.exit(3); });
}, 50);
setInterval(() => {}, 1000);
`,
      );
      return await runCli(
        [
          "local",
          "run",
          "--session",
          "checkout",
          "--verify",
          "--timeout",
          "20",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--",
          process.execPath,
          script,
        ],
        {
          env: {
            SENTRY_CONFIG_DIR: getConfigDir(),
            SENTRY_CLI_NO_TELEMETRY: "1",
            SENTRY_AUTH_TOKEN: "",
            SENTRY_TOKEN: "",
          },
        },
      );
    };
    const [web, api] = await Promise.all([
      app("web", "api", "sentry.javascript.react", {
        transaction: "/checkout",
        contexts: { trace: { trace_id: traceId, span_id: "a39103452fcf4abc" } },
        spans: [
          {
            trace_id: traceId,
            span_id: "b2c3d4e5f6a7b8c9",
            parent_span_id: "a39103452fcf4abc",
            description: "GET http://localhost:8000/api/cart",
          },
        ],
      }),
      app("api", "web", "sentry.python", {
        transaction: "GET /api/cart",
        contexts: {
          trace: {
            trace_id: traceId,
            span_id: "c3d4e5f6a7b8c9d0",
            parent_span_id: "b2c3d4e5f6a7b8c9",
          },
        },
      }),
    ]);
    for (const result of [web, api]) {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain(
        "Setup verified — trace 4c79f60c links GET http://localhost:8000/api/cart (sentry.javascript.react) to GET /api/cart (sentry.python)",
      );
    }
    expect(JSON.parse((await cli("session", "list")).stdout)).toMatchObject({
      sessions: [{ id: session.id, label: "checkout" }],
    });
  }, 90_000);

  test("fails verification in a session when no trace crosses two services", async () => {
    const port = await availablePort();
    const script = join(getConfigDir(), "lonely-api.cjs");
    await writeFile(
      script,
      `fetch(process.env.SENTRY_SPOTLIGHT, {
  method: "POST",
  headers: { "Content-Type": "application/x-sentry-envelope" },
  body: ${JSON.stringify(
    [
      "{}",
      JSON.stringify({ type: "transaction" }),
      JSON.stringify({
        transaction: "GET /api/cart",
        contexts: {
          trace: {
            trace_id: "5d8a71d22a3245d6a2fdbd9f7d2fd2a1",
            span_id: "c3d4e5f6a7b8c9d0",
          },
        },
      }),
    ].join("\n"),
  )},
});
setInterval(() => {}, 1000);
`,
    );
    const result = await runCli(
      [
        "local",
        "run",
        "--session",
        "lonely",
        "--verify",
        "--timeout",
        "2",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--",
        process.execPath,
        script,
      ],
      {
        env: {
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "spans from 1 trace arrived in session lonely, but no service continued another's trace",
    );
  }, 30_000);

  test("serves a session on 0.0.0.0, as in a container, to clients on the host", async () => {
    const { spawn } = await import("node:child_process");
    const { getCliCommand } = await import("../fixture.js");
    const port = await availablePort();
    const [executable, ...prefix] = getCliCommand();
    if (!executable) throw new Error("Missing CLI executable");
    const env = {
      ...process.env,
      SENTRY_CONFIG_DIR: getConfigDir(),
      SENTRY_CLI_NO_TELEMETRY: "1",
    };
    const args = ["local", "serve", "--host", "0.0.0.0", "--port"];
    const child = spawn(
      executable,
      [...prefix, ...args, String(port), "--quiet"],
      { env, stdio: "ignore" },
    );
    try {
      const url = `http://127.0.0.1:${port}`;
      await vi.waitFor(async () => {
        expect((await fetch(`${url}/health`)).status).toBe(200);
      }, 15_000);
      const sent = await fetch(`${url}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: '{}\n{"type":"event"}\n{"event_id":"e1","message":"from a container"}',
      });
      expect(sent.status).toBe(200);
      const issues = await fetch(`${url}/api/0/organizations/@local/issues/`);
      expect(await issues.json()).toMatchObject([
        { title: "from a container" },
      ]);
      expect((await fetch(`${url}/_local/v1/sessions`)).status).toBe(404);
    } finally {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGINT");
      await exited;
    }
  }, 30_000);

  test("serve consumes the scoped stream and a second foreground daemon cannot replace discovery", async () => {
    const { spawn } = await import("node:child_process");
    const { getCliCommand } = await import("../fixture.js");
    const port = await availablePort();
    const session = await createSession("existing", port);
    const before = await readFile(
      join(getConfigDir(), "local-control-plane.json"),
      "utf8",
    );
    const rejected = await cli(
      "daemon",
      "start",
      "--foreground",
      "--host",
      "127.0.0.1",
      "--port",
      String(await availablePort()),
    );
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toContain("local daemon stop");
    expect(rejected.stderr).not.toContain("Unexpected error");
    expect(
      await readFile(join(getConfigDir(), "local-control-plane.json"), "utf8"),
    ).toBe(before);
    const [executable, ...prefix] = getCliCommand();
    if (!executable) throw new Error("Missing CLI executable");
    const child = spawn(
      executable,
      [
        ...prefix,
        "local",
        "serve",
        "--session",
        "serve-e2e",
        "--max-envelopes",
        "1500",
        "--format",
        "json",
      ],
      {
        cwd: join(import.meta.dirname, "../.."),
        env: {
          ...process.env,
          SENTRY_CONFIG_DIR: getConfigDir(),
          SENTRY_CLI_NO_TELEMETRY: "1",
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const closed = new Promise<void>((resolve, reject) => {
      child.once("close", () => resolve());
      child.once("error", reject);
    });
    try {
      await expect
        .poll(
          async () => {
            const listed = JSON.parse(
              (await cli("session", "list")).stdout,
            ) as { sessions: { label: string; id: string }[] };
            return listed.sessions.find((item) => item.label === "serve-e2e")
              ?.id;
          },
          { timeout: 10000 },
        )
        .toBeDefined();
      const listed = JSON.parse((await cli("session", "list")).stdout) as {
        sessions: { label: string; id: string }[];
      };
      const id = listed.sessions.find((item) => item.label === "serve-e2e")?.id;
      if (!id) throw new Error("Missing serve session");
      const scoped = JSON.parse(
        (await cli("session", "view", id)).stdout,
      ) as Session;
      expect(
        JSON.parse((await cli("session", "retention", id)).stdout).maxEnvelopes,
      ).toBe(1500);
      await ingest(scoped, "e".repeat(32), "serve session");
      await expect
        .poll(() => stdout, { timeout: 5000 })
        .toContain("serve session");
      await ingest(session, "d".repeat(32), "other session");
      expect(stdout).not.toContain("other session");
      expect(child.exitCode, stderr).toBeNull();
      await cli("session", "close", id);
    } finally {
      child.kill("SIGTERM");
      await closed;
    }
  }, 30000);
});
