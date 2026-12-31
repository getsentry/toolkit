import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { composeSources } from "../../src/lib/compose-service.js";
import { TEST_TMP_DIR } from "../constants.js";

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(TEST_TMP_DIR, "compose-service-"));
  await mkdir(join(root, "app"));
  await writeFile(join(root, "app", "init.sql"), "");
});
afterAll(() => rm(root, { recursive: true, force: true }));

const sourcesOf = (service: Record<string, unknown>) =>
  composeSources(join(root, "app"), service);

test.each([
  ["a build folder", { build: "./web" }, ["./web"]],
  ["a build in the long form", { build: { context: "/x/web" } }, ["/x/web"]],
  ["a build with no folder", { build: { dockerfile_inline: "" } }, ["."]],
  ["develop alone", { develop: { watch: [] } }, ["."]],
  ["a path with a variable", { volumes: ["${SRC}:/app"] }, ["${SRC}"]],
])("finds %s", (_, service, sources) => {
  expect(sourcesOf(service)).toEqual(sources);
});

test("finds mounted folders, also as Compose resolves them", () => {
  const app = join(root, "app");
  const bind = (source: string, target = "/code") => ({
    volumes: [{ type: "bind", source, target }],
  });
  expect(sourcesOf({ volumes: [".:/app", "./dist:/app/dist:ro"] })).toEqual([
    app,
    join(app, "dist"),
  ]);
  expect(sourcesOf(bind(join(app, "web")))).toEqual([join(app, "web")]);
  expect(sourcesOf(bind(join(root, "web")))).toEqual([join(root, "web")]);
});

test("finds none in a ready-made image", () => {
  const app = join(root, "app");
  const volumes = [
    "data:/var/lib/data",
    "./init:/docker-entrypoint-initdb.d",
    "./init.sql:/init.sql",
    "~/.aws:/root/.aws",
    "/var/run/docker.sock:/var/run/docker.sock",
    { type: "volume", source: "data", target: "/code" },
    { type: "bind", source: join(app, "init.sql"), target: "/init.sql" },
    { type: "bind", source: join(root, ".aws"), target: "/root/.aws" },
    { type: "bind", source: join(app, "conf"), target: "/etc/nginx" },
    { type: "tmpfs", target: "/tmp" },
  ];
  expect(sourcesOf({ image: "postgres", volumes })).toEqual([]);
});
