import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  defaultComposeFiles,
  injectComposeEnv,
  parseComposeCommand,
  dockerPassesSignalsOn,
  readComposeProject,
  composeWords,
} from "../../../src/commands/local/docker-compose.js";
import { logger } from "../../../src/lib/logger.js";
import { useTestConfigDir } from "../../helpers.js";

const getDirectory = useTestConfigDir("docker-compose-");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("parseComposeCommand", () => {
  test.each([
    ["docker compose up web", "docker compose", "up web", false],
    [
      "docker compose -f a.yml --profile x up",
      "docker compose -f a.yml --profile x",
      "up",
      true,
    ],
    [
      "docker compose --file=a.yml up",
      "docker compose --file=a.yml",
      "up",
      true,
    ],
    ["docker-compose --verbose up", "docker-compose --verbose", "up", false],
    // `-f` after the subcommand follows logs; it names no file.
    ["docker compose logs -f", "docker compose", "logs -f", false],
  ])("%s", (command, prefix, rest, namesFiles) => {
    expect(parseComposeCommand(command.split(" "))).toMatchObject({
      prefix: prefix.split(" "),
      rest: rest.split(" "),
      namesFiles,
    });
  });

  test("leaves other commands alone", () => {
    expect(parseComposeCommand(["docker", "run", "x"])).toBeUndefined();
    expect(parseComposeCommand(["npm", "run", "dev"])).toBeUndefined();
  });
});

test("takes a shell command that is only a Compose command", () => {
  expect(composeWords(" docker compose  -f dev.yml up db ")).toEqual(
    "docker compose -f dev.yml up db".split(" "),
  );
  for (const command of [
    "npm run dev",
    "docker compose up && npm start",
    "TAG=1 docker compose up",
    "docker compose -f $FILE up",
    "docker compose -f 'my file.yml' up",
  ]) {
    expect(composeWords(command)).toBeUndefined();
  }
});

test("finds the default files as Compose does, also from a subdirectory", async () => {
  const root = getDirectory();
  const sub = join(root, "a", "b");
  await mkdir(sub, { recursive: true });
  for (const name of [
    "docker-compose.yml",
    "compose.yml",
    "docker-compose.override.yml",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- three small files
    await writeFile(join(root, name), "");
  }
  expect(defaultComposeFiles(sub)).toEqual([
    join(root, "compose.yml"),
    join(root, "docker-compose.override.yml"),
  ]);
});

// The fake `docker` is a script, which Windows can't start by name.
describe.skipIf(process.platform === "win32")("readComposeProject", () => {
  type Answers = {
    info?: string;
    gateway?: string;
    environment?: string;
    services?: Record<string, object>;
    written?: Record<string, object>;
    failure?: string;
    version?: string;
  };
  let calls: string;
  const warnings: string[] = [];

  /** Put a `docker` first on the PATH that gives these answers. */
  async function fakeDocker({
    info = "Ubuntu []",
    gateway = "172.17.0.1",
    environment = "",
    services = {},
    written = services,
    failure,
    version = "",
  }: Answers): Promise<void> {
    const bin = join(getDirectory(), "bin");
    calls = join(bin, "calls");
    await mkdir(bin, { recursive: true });
    const script = `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
require("fs").appendFileSync(${JSON.stringify(calls)}, args + " | " + (process.env.COMPOSE_FILE || "") + "\\n");
const say = (text) => process.stdout.write(text);
if (args.startsWith("info")) say(${JSON.stringify(info)});
else if (args.startsWith("version")) say(${JSON.stringify(version)});
else if (args.startsWith("network")) say(${JSON.stringify(gateway)});
else if (args.endsWith("--environment")) say(${JSON.stringify(environment)});
else if (${JSON.stringify(failure)}) { console.error(${JSON.stringify(failure)}); process.exit(1); }
else if (args.endsWith("--no-env-resolution")) say(${JSON.stringify(JSON.stringify({ services: written }))});
else if (args.includes("--format json")) say(${JSON.stringify(JSON.stringify({ services }))});
else { console.error("first line\\nno such command"); process.exit(1); }
`;
    await writeFile(join(bin, "docker"), script);
    await chmod(join(bin, "docker"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"]}`);
  }

  beforeEach(async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    warnings.length = 0;
    vi.spyOn(logger, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    await writeFile(join(getDirectory(), "compose.yaml"), "");
  });

  const read = (...args: string[]) =>
    readComposeProject(["docker", "compose", ...args], getDirectory());

  test.each([
    { version: "24.0.9\n", passesOn: false },
    { version: "25.0.0\n", passesOn: true },
    { version: "", passesOn: false },
  ])("docker $version passes signals on: $passesOn", async (answers) => {
    await fakeDocker(answers);
    expect(await dockerPassesSignalsOn(["docker", "compose", "up"])).toBe(
      answers.passesOn,
    );
  });

  test("docker-compose gets signals itself, and no docker gets none", async () => {
    vi.stubEnv("PATH", "/nonexistent");
    expect(await dockerPassesSignalsOn(["docker-compose", "up"])).toBe(true);
    expect(await dockerPassesSignalsOn(["docker", "compose", "up"])).toBe(
      false,
    );
  });

  test("adds its file after the project's own", async () => {
    await fakeDocker({ services: { web: {} } });
    const project = await read("up", "--build");
    expect(project?.withFile("/tmp/x.json")).toEqual({
      args: ["docker", "compose", "up", "--build"],
      env: {
        COMPOSE_FILE: [
          join(getDirectory(), "compose.yaml"),
          "/tmp/x.json",
        ].join(delimiter),
      },
    });
    // It asks Compose about the same files.
    expect(await readFile(calls, "utf8")).toContain(
      `config --format json | ${join(getDirectory(), "compose.yaml")}`.replace(
        "config",
        "--profile * config",
      ),
    );
  });

  test("keeps COMPOSE_FILE, with its separator, and -f files", async () => {
    await fakeDocker({
      environment: "COMPOSE_FILE=a.yml,b.yml\nCOMPOSE_PATH_SEPARATOR=,\n",
    });
    expect((await read("up"))?.withFile("x").env).toEqual({
      COMPOSE_FILE: "a.yml,b.yml,x",
    });
    expect((await read("-f", "a.yml", "up"))?.withFile("x")).toEqual({
      args: ["docker", "compose", "-f", "a.yml", "-f", "x", "up"],
      env: {},
    });
  });

  test("gives a service the same port on each run", async () => {
    await fakeDocker({ services: { web: {}, api: {} } });
    const first = await read("up");
    const second = await read("up");
    const web = first!.portFor("web");
    expect(web).toMatchObject({ address: "172.17.0.1", host: "172.17.0.1" });
    expect(second!.portFor("web")).toEqual(web);
    expect(first!.portFor("api").port).not.toBe(web.port);
  });

  test("knows which services a command starts and keeps running", async () => {
    const services = {
      web: {
        depends_on: {
          job: { condition: "service_completed_successfully" },
          api: { condition: "service_started" },
        },
      },
      api: { scale: 2 },
      job: {},
      off: { deploy: { replicas: 0 } },
    };
    await fakeDocker({ services });
    const started = async (...args: string[]) => [
      ...(await (await read(...args))!.startedServices()),
    ];
    expect(await started("up")).toEqual(["web", "api"]);
    expect(
      await started(
        "up",
        "--scale",
        "off=1",
        "--scale=api=0",
        "--attach",
        "web",
      ),
    ).toEqual(["web", "off"]);
    expect(await readFile(calls, "utf8")).not.toMatch(/json (web|off)/);
    expect(await started("up", "--no-deps", "web")).toEqual(["web"]);
    await started("run", "--rm", "web", "api");
    expect(await readFile(calls, "utf8")).toMatch(
      /^compose config --format json web \|/m,
    );
  });

  test("finds the port that a service publishes on this machine", async () => {
    await fakeDocker({
      services: {
        web: {
          ports: [{ protocol: "udp", published: "1" }, { published: "8080" }],
        },
        local: { ports: [{ host_ip: "127.0.0.1", published: "81" }] },
        lan: { ports: [{ host_ip: "192.168.1.4", published: "82" }] },
        random: { ports: [{ target: 80 }] },
        none: {},
      },
    });
    const { services } = (await read("up"))!;
    expect(services.map(({ page }) => page?.href)).toEqual([
      "http://localhost:8080/",
      "http://127.0.0.1:81/",
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("sends through loopback on Docker Desktop", async () => {
    await fakeDocker({ info: "Docker Desktop [name=seccomp]" });
    const desktop = { address: "127.0.0.1", host: "host.docker.internal" };
    expect((await read("up"))!.portFor("web")).toMatchObject(desktop);
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    await fakeDocker({ info: "OrbStack []" });
    expect((await read("up"))!.portFor("web")).toMatchObject(desktop);
  });

  test("replaces a DSN from a dotenv file only", async () => {
    vi.stubEnv("MY_DSN", "https://k@shell.example/1");
    const dsn = (host: string) => ({
      environment: { SENTRY_DSN: `https://k@${host}.example/1` },
    });
    const given = { environment: ["SENTRY_DSN=..."] };
    await fakeDocker({
      environment:
        "SENTRY_DSN=https://k@dotenv.example/1\nMY_DSN=https://k@shell.example/1",
      services: {
        written: dsn("written"),
        shell: dsn("shell"),
        dotenv: dsn("dotenv"),
        file: dsn("file"),
        none: { environment: { EMPTY: null } },
      },
      written: {
        written: given,
        shell: given,
        dotenv: given,
        file: { env_file: [{ path: join(getDirectory(), "app.env") }] },
      },
    });
    const services = (await read("up"))!.services;
    expect(
      Object.fromEntries(services.map(({ name, dsnFile }) => [name, dsnFile])),
    ).toEqual({
      written: undefined,
      shell: undefined,
      dotenv: ".env",
      file: "app.env",
      none: undefined,
    });
  });

  test.each([
    [{ info: "Ubuntu [name=rootless]" }, "rootless Docker"],
    // Such as a bridge of the user's own, which may be on the LAN.
    [{ gateway: "\n" }, "no default bridge"],
  ])("runs the command as it is with %j", async (answers, reason) => {
    await fakeDocker(answers);
    expect(await read("up")).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining(reason)]);
  });

  test("asks for a newer Compose when it lacks an option", async () => {
    await fakeDocker({ failure: "unknown flag: --no-env-resolution" });
    expect(await read("up")).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("Compose 2.35")]);
  });

  test("says what Docker said when it can't read the project", async () => {
    await fakeDocker({});
    vi.stubEnv("PATH", "/nonexistent");
    expect(await read("up")).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("ENOENT")]);
  });

  test("leaves commands alone that start no containers it could serve", async () => {
    await fakeDocker({});
    expect(await read("logs", "-f")).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(await read("up", "-d")).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("-d")]);
    expect(await read("run", "--rm", "-d", "web")).toBeUndefined();
    expect(warnings).toHaveLength(2);
    // The option of the command in the container.
    expect(await read("run", "web", "server", "-d")).toBeDefined();
    expect(warnings).toHaveLength(2);
  });

  test("writes only what changes, and removes the file", async () => {
    await fakeDocker({
      services: { web: { environment: { KEPT: "1", OLD: "a" } } },
    });
    const injected = await injectComposeEnv((await read("up"))!, async () => ({
      KEPT: "1",
      OLD: "b",
      NEW: "c$d",
      UNSET: undefined,
    }));
    const file = injected!.env["COMPOSE_FILE"]!.split(delimiter).at(-1)!;
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      services: { web: { environment: { OLD: "b", NEW: "c$$d" } } },
    });
    await injected!.cleanup();
    await expect(readFile(file)).rejects.toThrow("ENOENT");
  });

  test("runs the command as it is when a port can't open", async () => {
    await fakeDocker({ services: { web: {} } });
    const injected = await injectComposeEnv((await read("up"))!, async () => {
      throw new Error("can't listen on 172.17.0.1");
    });
    expect(injected).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("can't listen")]);
  });
});
