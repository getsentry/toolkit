import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  appOptions,
  findSuggestedApps,
} from "../../../src/commands/local/suggested-apps.js";
import { useTestConfigDir } from "../../helpers.js";

const getDirectory = useTestConfigDir("suggested-apps-");

afterEach(() => {
  vi.unstubAllEnvs();
});

const script = (...names: string[]) =>
  JSON.stringify({
    scripts: Object.fromEntries(names.map((name) => [name, "node x.js"])),
  });

/** Write files by path, and find the apps among them. */
async function findIn(files: Record<string, string>) {
  const root = getDirectory();
  for (const [name, contents] of Object.entries(files)) {
    const path = join(root, name);
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await mkdir(dirname(path), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await writeFile(path, contents);
  }
  return await findSuggestedApps(root);
}

test("finds apps in the project's folders, apps/*, and services/*", async () => {
  const apps = await findIn({
    "web/package.json": script("dev"),
    "apps/web/package.json": script("start", "start:dev"),
    "services/pay.api/main.go": "package main\n",
    "services/pay.api/go.mod": "module x\n",
    "packages/ui/package.json": script("dev"),
    "apps/web/nested/package.json": script("dev"),
  });
  expect(apps).toEqual([
    { name: "web", directory: "web", command: "npm run dev" },
    {
      name: "apps-web",
      directory: "apps/web",
      command: "npm run start:dev",
    },
    { name: "pay-api", directory: "services/pay.api", command: "go run ." },
  ]);
});

test("skips folders with no app of the project", async () => {
  const names = [
    "docs",
    "example-app",
    "examples",
    "tests",
    "templates",
    "fixtures",
    "node_modules",
    ".cache",
    "apps/web_test",
  ];
  const files = names.map((name) => [`${name}/package.json`, script("dev")]);
  expect(
    await findIn({
      ...Object.fromEntries(files),
      // Go code to import, and only a database.
      "lib/go.mod": "module x\n",
      "lib/lib.go": "package lib\n",
      "infra/compose.yaml": "services: { db: { image: postgres } }\n",
      // A Python package, which starts from its parent folder.
      "app/__init__.py": "",
      "app/main.py": "from fastapi import FastAPI\n\napp = FastAPI()\n",
      "contest/package.json": script("dev"),
    }),
  ).toMatchObject([{ name: "contest" }]);
});

test("adds the containers that the apps may need", async () => {
  const databases = "services: { db: { image: postgres } }\n";
  const root = getDirectory();
  expect(await findIn({ "compose.yaml": databases })).toEqual([]);
  const apps = await findIn({
    "web/package.json": script("dev"),
    "api/compose.yaml": "services: { api: { build: . } }\n",
  });
  expect(apps).toMatchObject([
    { name: "api", directory: "api", command: "docker compose up" },
    { name: "web" },
    { name: "containers", directory: ".", found: "compose.yaml (db)" },
  ]);
  expect(appOptions(apps, root)).toContain(
    "--app containers='docker compose up'",
  );
  // `--app` alone would start it in a folder with its name.
  await mkdir(join(root, "containers"));
  expect(appOptions(apps, root)).toContain(
    "--app containers@root='docker compose up'",
  );
  const more = await findIn({ "containers/package.json": script("dev") });
  expect(more.map(({ name }) => name)).toEqual([
    "api",
    "containers",
    "web",
    "docker-compose",
  ]);
});

test("uses each app's own Python, and not the shell's app", async () => {
  vi.stubEnv("VIRTUAL_ENV", getDirectory());
  vi.stubEnv("FLASK_APP", "other");
  const [folder, python] =
    process.platform === "win32"
      ? ["Scripts", "python.exe"]
      : ["bin", "python"];
  const own = join(".venv", folder, python);
  expect(
    await findIn({
      [`${folder}/${python}`]: "",
      "api/manage.py": "",
      [`api/.venv/${folder}/${python}`]: "",
      "lib/pyproject.toml": "",
    }),
  ).toEqual([
    {
      name: "api",
      directory: "api",
      command: `${own} manage.py runserver`,
    },
  ]);
});

test("stops at eight", async () => {
  const files = Array.from({ length: 10 }, (_, index) => [
    `services/s${index}/package.json`,
    script("dev"),
  ]);
  expect(await findIn(Object.fromEntries(files))).toHaveLength(8);
});

test.skipIf(process.platform === "win32")(
  "a shell reads the options as they are meant",
  () => {
    const options = appOptions(
      [
        {
          name: "it-s-web",
          directory: "apps/it's web",
          command: "npm run dev",
        },
        { name: "api", directory: "api", command: "flask --app 'app:f()'" },
        { name: "jobs", directory: "services/jobs", command: "go run ." },
        { name: "shop", directory: "shop", command: "npm start" },
      ],
      "/work/shop",
    );
    const { stdout } = spawnSync("sh", ["-c", `printf '%s\\n' ${options}`], {
      encoding: "utf-8",
    });
    expect(stdout.trim().split("\n")).toEqual([
      "--app",
      "it-s-web=npm run dev",
      "--app-cwd",
      "it-s-web=apps/it's web",
      "--app",
      "api=flask --app 'app:f()'",
      "--app",
      "jobs=go run .",
      "--app-cwd",
      "jobs=services/jobs",
      // Its name alone would mean the project's own folder.
      "--app",
      "shop=npm start",
      "--app-cwd",
      "shop=shop",
    ]);
  },
);
