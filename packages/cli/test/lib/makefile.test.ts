/** Finding what a Makefile starts, from its text. */

import { describe, expect, test } from "vitest";
import { findMakeTarget } from "../../src/lib/makefile.js";

const SERVERS = `
api:
\tuvicorn app:app --reload
web:
\tcd web && npm run dev
`;

describe("findMakeTarget: which target", () => {
  const targetOf = (makefile: string) => findMakeTarget(makefile)?.target;

  test("takes dev whatever it does, and before any other", () => {
    expect(targetOf("run:\n\tnpm run dev\ndev:\n\t./scripts/up.sh\n")).toBe(
      "dev",
    );
  });

  test("takes the others in order", () => {
    expect(targetOf("up run serve start:\n\tnpm run dev\n")).toBe("start");
    expect(targetOf("up run serve:\n\tnpm run dev\n")).toBe("serve");
    expect(targetOf("up run:\n\tnpm run dev\n")).toBe("run");
  });

  test.each([
    "npm --prefix web run start:dev",
    "@cd web && pnpm dev",
    "PORT=3000 yarn start",
    "npx vite --host",
    "$(PYTHON) manage.py runserver",
    "poetry run python manage.py runserver 0.0.0.0:8000",
    "uv run --no-sync uvicorn app:app",
    "${PYTHON} -m uvicorn app:app",
    "$(VENV)/bin/uvicorn app:app",
    ". venv/bin/activate && flask --app app run",
    "(cd api && go run ./cmd/api)",
    "bundle exec rails server",
    "docker compose -f dev.yml up --build",
    "$(DOCKER_COMPOSE) up",
    "$(COMPOSE_CMD) -f dev.yml up",
    "node src/server.js",
    "npm run build \\\n\t&& npm start",
    "-npm run dev",
    "echo $(shell a; b) && npm run dev",
    "docker compose up -d db && ./gradlew bootRun",
  ])("knows a server: %s", (command) => {
    expect(targetOf(`run:\n\t${command}\n`)).toBe("run");
  });

  test.each([
    "./bin/tool",
    "npm run build",
    "npm run dev-setup",
    "npx vite build",
    "docker compose up -d",
    "docker compose up --build --detach",
    "$(COMPOSE) up -d",
    "docker run app",
    '@echo "Run npm run dev; docker compose up"',
    "pip install uvicorn",
    "pkill -f uvicorn",
    "cd web && make api",
    "$(MAKE) -C web api",
  ])("knows no server: %s", (command) => {
    expect(targetOf(`run:\n\t${command}\n${SERVERS}`)).toBeUndefined();
  });

  test("follows the targets a target needs or runs", () => {
    expect(targetOf(`run: build api\n${SERVERS}`)).toBe("run");
    expect(targetOf(`run: ; $(MAKE) api\n${SERVERS}`)).toBe("run");
    expect(targetOf("run: start\nstart: run\n")).toBeUndefined();
  });

  test("reads what it can around lines it doesn't know", () => {
    const odd = "<<<<<<< HEAD\n$(X\n\"\n\t'\nx = $(y:.c=.o) # z\n";
    expect(targetOf(`${odd}run:\n\tnpm run dev`)).toBe("run");
    expect(targetOf(`run:\r\n\tnpm run dev\r\n${odd}`)).toBe("run");
    expect(targetOf("")).toBeUndefined();
  });

  test("reads no rules from a define", () => {
    expect(
      targetOf("define HELP\ndev: starts it\nendef\nbuild:\n\ttrue\n"),
    ).toBeUndefined();
  });
});

describe("findMakeTarget: targets side by side", () => {
  const processesOf = (makefile: string) => findMakeTarget(makefile)?.processes;

  test.each([
    ["$(MAKE) -j", "dev:\n\t$(MAKE) -j api web\n"],
    ["make -j2", "dev: ## Start all\n\t@make -j2 api web\n"],
    ["make -j 2", "dev:\n\tmake -j 2 api web\n"],
    ["a call whose errors are ignored", "dev:\n\t-@$(MAKE) -j2 api web\n"],
    ["a call with a comment", "dev:\n\t$(MAKE) -j2 api web # both\n"],
    ["a line with only a tab", "dev:\n\t$(MAKE) -j2 api web\n\t\n"],
    ["a call over two lines", "dev:\n\t$(MAKE) -j2 \\\n\t\tapi web\n"],
    ["the number last", "dev:\n\t${MAKE} --no-print-directory api web -j2\n"],
    [
      "a line that prints",
      'dev:\n\t@echo "$(BLUE)Go; go"\n\t$(MAKE) -j api web\n',
    ],
    ["prerequisites", ".PHONY: dev\ndev: api web # both\n"],
    ["a comment right after the colon", "dev:# all\n\t$(MAKE) -j api web\n"],
    [
      "a file named with a variable",
      "dev:\n\t$(MAKE) -j api web\n$(BIN)/air: go.mod\n\ttrue\n",
    ],
    ["a .env include", "-include .env\ndev:\n\t$(MAKE) -j api web\n"],
    [
      "prerequisites of their own",
      "dev:\n\t$(MAKE) -j api web\napi: venv\nweb: node_modules\n",
    ],
  ])("splits %s", (_name, makefile) => {
    expect(processesOf(makefile + SERVERS)).toEqual([
      { name: "api", command: "make api" },
      { name: "web", command: "make web" },
    ]);
  });

  test.each([
    {
      name: "a shared need",
      makefile:
        "dev:\n\tmake -j api web\napi: deps\nweb: deps\ndeps:\n\ttrue\n",
      setup: ["deps", "make deps"],
      api: "make -o deps api",
      web: "make -o deps web",
    },
    {
      name: "a shared need of prerequisites",
      makefile: "dev: api web\napi: deps\nweb: deps\ndeps:\n\ttrue\n",
      setup: ["deps", "make deps"],
      api: "make -o deps api",
      web: "make -o deps web",
    },
    {
      name: "a setup step",
      makefile: "dev: deps\n\tmake -j api web\ndeps:\n\ttrue\n",
      setup: ["deps", "make deps"],
      api: "make api",
      web: "make web",
    },
    {
      name: "several of them, and what they need",
      makefile:
        "dev: env\n\tmake -j api web\napi: db venv own\nweb: venv db\ndb venv: tools\nenv tools own:\n\ttrue\n",
      setup: ["setup", "make env db venv"],
      api: "make -o db -o tools -o venv api",
      web: "make -o venv -o tools -o db web",
    },
    {
      name: "a shared file in a directory",
      makefile:
        "dev:\n\tmake -j api web\napi web: ui/node_modules\nui/node_modules: package.json\n\ttrue\n",
      setup: ["setup", "make ui/node_modules"],
      api: "make -o ui/node_modules api",
      web: "make -o ui/node_modules web",
    },
  ])("makes $name first", ({ makefile, setup, api, web }) => {
    const [name, command] = setup;
    expect(processesOf(makefile + SERVERS)).toEqual([
      { name, command },
      { name: "api", command: api, after: name },
      { name: "web", command: web, after: name },
    ]);
  });

  test("shares a file that no rule makes", () => {
    const makefile = "dev:\n\tmake -j api web\napi web: .env\n";
    expect(processesOf(makefile + SERVERS)).toHaveLength(2);
  });

  test.each([
    ["no -j", "dev:\n\t$(MAKE) api web\n"],
    ["fewer jobs than targets", "dev:\n\t$(MAKE) -j1 api web\n"],
    ["one target", "dev:\n\t$(MAKE) -j api\n"],
    ["a setup step that is a server", "dev: api\n\t$(MAKE) -j api web\n"],
    [
      "a setup step that leaves a command running",
      "dev: db\n\t$(MAKE) -j api web\ndb:\n\tpostgres &\n",
    ],
    ["a setup step from a variable", "dev: $(DEPS)\n\tmake -j api web\n"],
    ["another command", "dev:\n\tnpm ci\n\t$(MAKE) -j api web\n"],
    ["a line that prints to a file", "dev:\n\techo x > y\n\tmake -j api web\n"],
    [
      "a line that runs to print",
      "dev:\n\techo $(shell x)\n\tmake -j api web\n",
    ],
    ["a variable for the targets", "dev:\n\t$(MAKE) -j api web PORT=1\n"],
    ["a variable for the target", "dev: PORT=1\ndev:\n\t$(MAKE) -j api web\n"],
    ["a name from a variable", "dev:\n\t$(MAKE) -j api $(WEB)\n"],
    ["a need from a variable", "dev:\n\tmake -j api web\napi: $(DEPS)\n"],
    [
      "rules for a variable's targets",
      "dev:\n\tmake -j api web\n$(APPS): install\n",
    ],
    [
      "rules for a function's targets",
      "dev:\n\tmake -j api web\n$(addprefix a,$(PI)): install\n",
    ],
    [
      "rules for a name with a variable",
      "dev:\n\tmake -j api web\nw$(EB): install\n",
    ],
    ["a static pattern rule", "dev:\n\tmake -j api web\napi web: %: %.stamp\n"],
    ["generated rules", "dev:\n\tmake -j api web\n$(eval $(call app,api))\n"],
    ["a target it doesn't have", "dev:\n\t$(MAKE) -j api worker\n"],
    [
      "a file that needs what is shared",
      "dev:\n\tmake -j api web\napi: deps\nweb: ui\nui: deps\ndeps:\n\ttrue\n",
    ],
    ["a target that needs the other", "dev:\n\tmake -j api web\nweb: api\n"],
    ["an include", "include common.mk\ndev:\n\t$(MAKE) -j api web\n"],
    ["a conditional", "ifdef X\ndev:\n\t$(MAKE) -j api web\nendif\n"],
    [".NOTPARALLEL", ".NOTPARALLEL:\ndev:\n\t$(MAKE) -j api web\n"],
    ["a shell &", "dev:\n\t$(MAKE) api & $(MAKE) web\n"],
    ["a prerequisite that is no server", "dev: api build\nbuild:\n\ttrue\n"],
    ["a server in the background", "dev: bg web\nbg:\n\tuvicorn app:app &\n"],
    ["a second recipe", "dev:\n\tmake -j api web\ndev:\n\ttrue\n"],
  ])("does not split %s", (_name, makefile) => {
    const found = findMakeTarget(makefile + SERVERS);
    expect(found).toEqual({ target: "dev", processes: undefined });
  });
});
