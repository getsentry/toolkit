import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  startBackingServices,
  startsCompose,
} from "../../../src/commands/local/backing-services.js";
import { logger } from "../../../src/lib/logger.js";
import { useTestConfigDir } from "../../helpers.js";

const getDirectory = useTestConfigDir("backing-services-");

test("tells a command that starts Compose itself", () => {
  expect(startsCompose(["sh", "-c", "docker compose up -d && next"])).toBe(
    true,
  );
  expect(startsCompose(["docker-compose up"])).toBe(true);
  expect(startsCompose(["npm run dev", "node compose.js"])).toBe(false);
});

// The fake `docker` is a script, which Windows can't start by name.
describe.skipIf(process.platform === "win32")("startBackingServices", () => {
  const warnings: string[] = [];

  /** Put a `docker` first on the PATH that gives these answers. */
  async function fakeDocker({
    running = "",
    up = 0,
    states = "",
    broken = false,
  }): Promise<void> {
    const bin = join(getDirectory(), "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, "docker"),
      `#!/bin/sh
echo "$*" >> "${bin}/calls"
${broken ? "echo no daemon >&2; exit 1" : ""}
case "$*" in
  *"config --services") printf 'db\\ncache\\n' ;;
  *"--status running") printf '${running}' ;;
  *" up "*) exit ${up} ;;
  *"ps --all"*) printf '${states}' ;;
esac
`,
    );
    await chmod(join(bin, "docker"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"]}`);
  }
  const changes = async () =>
    (await readFile(join(getDirectory(), "bin", "calls"), "utf-8"))
      .split("\n")
      .filter((call) => / (?:up|stop) /.test(call));

  beforeEach(async () => {
    warnings.length = 0;
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    await writeFile(
      join(getDirectory(), "compose.yaml"),
      "services: { db: { image: postgres }, cache: { image: redis } }\n",
    );
  });

  test("starts only what doesn't run yet, and stops only that, once", async () => {
    await fakeDocker({ running: "cache\\n" });
    const backing = await startBackingServices(getDirectory());
    await Promise.all([backing?.stop(), backing?.stop()]);
    expect(await changes()).toEqual([
      "compose up --detach --wait --no-deps --no-recreate db",
      "compose stop db",
    ]);
    expect(warnings).toEqual([]);
  });

  test("leaves everything alone when all of it runs", async () => {
    await fakeDocker({ running: "db\\ncache\\n" });
    expect(await startBackingServices(getDirectory())).toBeUndefined();
    expect(await changes()).toEqual([]);
  });

  test("names a service that isn't up, but not a job that is done", async () => {
    await fakeDocker({
      up: 1,
      states: "db exited 1 \\ncache exited 0 \\n",
    });
    expect(await startBackingServices(getDirectory())).toBeDefined();
    expect(warnings).toEqual([
      "Not up: db. See why with: docker compose logs db",
    ]);
  });

  test("goes on without Docker", async () => {
    await fakeDocker({ broken: true });
    expect(await startBackingServices(getDirectory())).toBeUndefined();
    expect(warnings).toEqual([
      "Could not start the services in compose.yaml: no daemon",
    ]);
  });

  test("does nothing for a file with an app in it", async () => {
    await fakeDocker({});
    await writeFile(
      join(getDirectory(), "compose.yaml"),
      "services: { web: { build: . }, db: { image: postgres } }\n",
    );
    expect(await startBackingServices(getDirectory())).toBeUndefined();
  });
});
