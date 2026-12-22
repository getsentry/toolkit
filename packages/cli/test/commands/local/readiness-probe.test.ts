/** Running a process's `readiness_probe`. */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type ReadinessProbe,
  startProbe,
} from "../../../src/commands/local/readiness-probe.js";

const node = (script: string) => `"${process.execPath}" -e "${script}"`;

describe("startProbe", () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  /** Start a fast probe, with what it reports. */
  function start(
    check: ReadinessProbe["check"],
    overrides: Partial<ReadinessProbe> = {},
    env: Record<string, string | undefined> = process.env,
  ) {
    const onCheck = vi.fn<(failure: string | undefined) => void>();
    const onGiveUp = vi.fn<(failure: string) => void>();
    stop = startProbe(
      {
        check,
        initialDelaySeconds: 0,
        periodSeconds: 0.02,
        timeoutSeconds: 10,
        failureThreshold: 2,
        ...overrides,
      },
      { env, shell: true, onCheck, onGiveUp },
    );
    return { onCheck, onGiveUp, stop };
  }

  describe("with a command", () => {
    const cwd = process.cwd();

    test("passes on exit code 0, with the process's env", async () => {
      const { onCheck, onGiveUp } = start(
        {
          command: node("process.exit(process.env.PROBE === 'yes' ? 0 : 1)"),
          cwd,
        },
        {},
        { ...process.env, PROBE: "yes" },
      );
      await vi.waitFor(() => expect(onCheck).toHaveBeenCalled(), 10_000);
      expect(onCheck).toHaveBeenCalledWith(undefined);
      expect(onGiveUp).not.toHaveBeenCalled();
    }, 15_000);

    test("gives up once after enough failures in a row", async () => {
      const command = node("process.exit(3)");
      const { onCheck, onGiveUp } = start({ command, cwd });
      await vi.waitFor(
        () => expect(onCheck.mock.calls.length).toBeGreaterThan(2),
        10_000,
      );
      expect(onGiveUp.mock.calls).toEqual([
        [`"${command}" exited with code 3`],
      ]);
    }, 15_000);

    test("kills a command that takes too long, not only its shell", async () => {
      const dir = await mkdtemp(join(tmpdir(), "probe-"));
      try {
        // `;` keeps the shell around as the command's parent.
        const { onCheck } = start(
          {
            command: `${node("require('node:fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)")}${process.platform === "win32" ? "" : "; true"}`,
            cwd: dir,
          },
          { timeoutSeconds: 1.5, periodSeconds: 60 },
        );
        await vi.waitFor(() => expect(onCheck).toHaveBeenCalled(), 10_000);
        expect(onCheck).toHaveBeenCalledWith(
          expect.stringContaining("took too long"),
        );
        if (process.platform !== "win32") {
          const pid = Number(await readFile(join(dir, "pid"), "utf8"));
          await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }, 15_000);
  });

  describe("with a URL", () => {
    const savedFetch = globalThis.fetch;
    let server: Server;
    let url: string;
    const statuses: number[] = [];

    beforeEach(async () => {
      // The test setup blocks fetch; this server is the test's own.
      globalThis.fetch =
        (globalThis as { __originalFetch?: typeof fetch }).__originalFetch ??
        savedFetch;
      server = createServer((request, response) => {
        response.statusCode =
          request.headers["x-probe"] === "yes"
            ? (statuses.shift() ?? 200)
            : 400;
        response.end("body");
      });
      await new Promise<void>((done) =>
        server.listen(0, "127.0.0.1", () => done()),
      );
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });
    afterEach(async () => {
      stop?.();
      globalThis.fetch = savedFetch;
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    });

    test("compares the status, and starts counting again after a pass", async () => {
      statuses.push(503, 200, 503, 200);
      const { onCheck, onGiveUp } = start({
        url,
        headers: { "X-Probe": "yes" },
        status: 200,
      });
      await vi.waitFor(
        () => expect(onCheck.mock.calls.length).toBeGreaterThan(3),
        10_000,
      );
      expect(onCheck.mock.calls.slice(0, 4)).toEqual([
        [`${url} answered 503`],
        [undefined],
        [`${url} answered 503`],
        [undefined],
      ]);
      expect(onGiveUp).not.toHaveBeenCalled();
    }, 15_000);

    test("reports nothing once it is stopped", async () => {
      const { onCheck, stop: stopProbe } = start(
        { url, headers: {}, status: 200 },
        { initialDelaySeconds: 0.05 },
      );
      stopProbe();
      await new Promise((done) => setTimeout(done, 200));
      expect(onCheck).not.toHaveBeenCalled();
    });
  });
});
