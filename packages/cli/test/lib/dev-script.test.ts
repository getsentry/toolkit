/**
 * Unit tests for detectDevCommand.
 *
 * Note: Core invariants (script priority detection for arbitrary script names)
 * are tested via property-based tests in dev-script.property.test.ts. These
 * tests focus on filesystem integration, fallback chains, and priority ordering.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type DetectOptions,
  detectDevCommand as detectWithEnv,
  readComposeWithoutApp,
} from "../../src/lib/dev-script.js";
import { whichSync } from "../../src/lib/which.js";
import { TEST_TMP_DIR } from "../constants.js";

vi.mock("../../src/lib/which.js", () => ({ whichSync: vi.fn() }));

/** Make only these commands resolvable on the mocked PATH. */
function onPath(...commands: string[]): void {
  vi.mocked(whichSync).mockImplementation((cmd) =>
    commands.includes(cmd) ? `/usr/bin/${cmd}` : null,
  );
}

/**
 * Detect as on Linux with an empty env, so the runner's OS, VIRTUAL_ENV, or
 * FLASK_APP never leaks in. Windows cases pass `platform: "win32"`.
 */
function detectDevCommand(cwd: string, options: DetectOptions = {}) {
  return detectWithEnv(cwd, { env: {}, platform: "linux", ...options });
}

/** Create an empty executable stand-in inside the temp project. */
async function touch(...segments: string[]): Promise<string> {
  const path = join(tmpDir, ...segments);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "");
  return path;
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "dev-script-test-"));
  onPath("python", "python3");
});

afterEach(async () => {
  try {
    await rm(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

describe("detectDevCommand", () => {
  test("detects package.json scripts.dev", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "next dev" } }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.args).toEqual(["next", "dev"]);
    expect(result!.source).toBe("package.json scripts.dev");
  });

  test("detects package.json scripts.start when dev is absent", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { start: "node server.js" } }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.args).toEqual(["node", "server.js"]);
    expect(result!.source).toBe("package.json scripts.start");
  });

  test("falls through package.json with no scripts", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", version: "1.0.0" }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("detects manage.py (Django)", async () => {
    await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.args).toEqual(["python", "manage.py", "runserver"]);
    expect(result!.source).toBe("manage.py");
  });

  test("detects app.py", async () => {
    await writeFile(join(tmpDir, "app.py"), "from flask import Flask");
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.args).toEqual(["python", "app.py"]);
    expect(result!.source).toBe("app.py");
  });

  test("detects main.py", async () => {
    await writeFile(join(tmpDir, "main.py"), "print('hello')");
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.args).toEqual(["python", "main.py"]);
    expect(result!.source).toBe("main.py");
  });

  test.each([
    ["python3 only", ["python3"], "python3"],
    ["python only", ["python"], "python"],
    ["neither", [], "python"],
  ])(
    "uses the Python on PATH for manage.py (%s)",
    async (_label, commands, expected) => {
      // Ubuntu and Debian ship only python3 (CLI-3NK).
      onPath(...commands);
      await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
      const result = await detectDevCommand(tmpDir);
      expect(result!.args).toEqual([expected, "manage.py", "runserver"]);
    },
  );

  test("detects go.mod", async () => {
    await writeFile(join(tmpDir, "go.mod"), "module example.com/myapp");
    await writeFile(join(tmpDir, "main.go"), "// x\npackage main\n");
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.args).toEqual(["go", "run", "."]);
    expect(result!.source).toBe("go.mod");
  });

  test.each([
    ["lib.go", "package lib\n"],
    ["main_test.go", "package main\n"],
    ["gen.go", "//go:build ignore\n\npackage main\n"],
  ])("ignores a go.mod with only %s", async (name, source) => {
    await writeFile(join(tmpDir, "go.mod"), "module example.com/myapp");
    await writeFile(join(tmpDir, name), source);
    expect(await detectDevCommand(tmpDir)).toBeNull();
  });

  test.each([
    "compose.yaml",
    "compose.yml",
    "docker-compose.yml",
    "docker-compose.yaml",
  ])("detects %s", async (filename) => {
    await writeFile(join(tmpDir, filename), "services: {}");
    expect(await detectDevCommand(tmpDir)).toMatchObject({
      args: ["docker", "compose", "up"],
      source: filename,
    });
  });

  test("returns null for empty directory", async () => {
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("package.json takes priority over manage.py", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite" } }),
    );
    await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.source).toBe("package.json scripts.dev");
  });

  test("prefers dev over start in package.json", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { start: "node index.js", dev: "vite" } }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.source).toBe("package.json scripts.dev");
    expect(result!.args).toEqual(["vite"]);
  });

  test("prefers develop over serve", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({
        scripts: { serve: "serve dist", develop: "gatsby develop" },
      }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.source).toBe("package.json scripts.develop");
  });

  test("falls back to python file for a script that runs itself", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      'from fastapi import FastAPI\napp = FastAPI()\nif __name__ == "__main__":\n    import uvicorn\n    uvicorn.run(app)\n',
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({ args: ["python", "main.py"], source: "main.py" });
  });
});

describe("detectDevCommand: Python virtualenv", () => {
  test("uses .venv/bin/python when the venv is not activated", async () => {
    const python = await touch(".venv", "bin", "python");
    await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([python, "manage.py", "runserver"]);
  });

  test("falls back to venv/ when there is no .venv/", async () => {
    const python = await touch("venv", "bin", "python");
    await writeFile(join(tmpDir, "main.py"), "print('hello')");
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([python, "main.py"]);
  });

  test("prefers .venv/ over venv/", async () => {
    const python = await touch(".venv", "bin", "python");
    await touch("venv", "bin", "python");
    await writeFile(join(tmpDir, "main.py"), "print('hello')");
    const result = await detectDevCommand(tmpDir);
    expect(result!.args[0]).toBe(python);
  });

  test("prefers the activated VIRTUAL_ENV", async () => {
    const python = await touch("elsewhere", "bin", "python");
    await touch(".venv", "bin", "python");
    await writeFile(join(tmpDir, "main.py"), "print('hello')");
    const result = await detectDevCommand(tmpDir, {
      env: { VIRTUAL_ENV: join(tmpDir, "elsewhere") },
    });
    expect(result!.args[0]).toBe(python);
  });

  test("uses Scripts\\python.exe on Windows", async () => {
    const python = await touch(".venv", "Scripts", "python.exe");
    await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
    const result = await detectDevCommand(tmpDir, { platform: "win32" });
    expect(result!.args).toEqual([python, "manage.py", "runserver"]);
  });

  test("ignores a venv directory with no interpreter", async () => {
    await mkdir(join(tmpDir, ".venv"));
    await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual(["python", "manage.py", "runserver"]);
  });
});

/** A top-level app whose framework only the declared dependencies name. */
const APP_FACTORY = "from myapp import create_app\n\napp = create_app()\n";

describe("detectDevCommand: FastAPI", () => {
  const FASTAPI_APP = "from fastapi import FastAPI\n\napp = FastAPI()\n";

  test("runs main.py through uvicorn", async () => {
    await writeFile(join(tmpDir, "main.py"), FASTAPI_APP);
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["python", "-m", "uvicorn", "main:app", "--reload"],
      source: "main.py (FastAPI)",
    });
  });

  test("uses the venv interpreter for uvicorn", async () => {
    const python = await touch(".venv", "bin", "python");
    await writeFile(join(tmpDir, "app.py"), FASTAPI_APP);
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      python,
      "-m",
      "uvicorn",
      "app:app",
      "--reload",
    ]);
  });

  test("uses the name the app is assigned to", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      "import fastapi\napi: fastapi.FastAPI = fastapi.FastAPI()\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toContain("main:api");
  });

  test("uses uvicorn even when the venv has a fastapi script", async () => {
    // Plain `fastapi` installs a `fastapi` script that fails without
    // `fastapi[standard]`, so its presence does not mean `fastapi dev` works.
    const python = await touch(".venv", "bin", "python");
    await touch(".venv", "bin", "fastapi");
    await writeFile(join(tmpDir, "main.py"), FASTAPI_APP);
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      python,
      "-m",
      "uvicorn",
      "main:app",
      "--reload",
    ]);
  });

  test("uses the Windows venv interpreter for uvicorn", async () => {
    const python = await touch(".venv", "Scripts", "python.exe");
    await writeFile(join(tmpDir, "main.py"), FASTAPI_APP);
    const result = await detectDevCommand(tmpDir, { platform: "win32" });
    expect(result!.args[0]).toBe(python);
  });

  test.each([
    [
      "pyproject.toml",
      '[project]\ndependencies = ["fastapi[standard]>=0.110"]\n',
    ],
    ["requirements.txt", "fastapi==0.115.0\nuvicorn\n"],
  ])("detects FastAPI declared in %s", async (manifest, contents) => {
    await writeFile(join(tmpDir, manifest), contents);
    await writeFile(join(tmpDir, "main.py"), APP_FACTORY);
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      "python",
      "-m",
      "uvicorn",
      "main:app",
      "--reload",
    ]);
  });

  test("detects FastAPI declared as a Poetry dependency", async () => {
    await writeFile(
      join(tmpDir, "pyproject.toml"),
      '[tool.poetry.dependencies]\nfastapi = "^0.115"\n',
    );
    await writeFile(join(tmpDir, "main.py"), APP_FACTORY);
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py (FastAPI)");
  });

  test("ignores a framework named only in prose or comments", async () => {
    await writeFile(
      join(tmpDir, "pyproject.toml"),
      '[project]\ndescription = "A flask demo"\n# fastapi later\n',
    );
    await writeFile(join(tmpDir, "main.py"), "print('hello')");
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py");
  });

  test("does not mistake fastapi-users for FastAPI", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "fastapi-users\n");
    await writeFile(join(tmpDir, "main.py"), APP_FACTORY);
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py");
  });

  test("reads multi-line PEP 621 and optional dependency arrays", async () => {
    await writeFile(
      join(tmpDir, "pyproject.toml"),
      [
        "[project]",
        "dependencies = [",
        '  "sentry-sdk[fastapi]>=2",',
        "]",
        "",
        "[project.optional-dependencies]",
        "web = [",
        '  "fastapi[standard]>=0.110",',
        "]",
      ].join("\n"),
    );
    await writeFile(join(tmpDir, "main.py"), APP_FACTORY);
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py (FastAPI)");
  });

  test("ignores a framework in pyproject keys that are not dependencies", async () => {
    await writeFile(
      join(tmpDir, "pyproject.toml"),
      '[project]\nkeywords = ["flask", "fastapi"]\ndependencies = []\n',
    );
    await writeFile(join(tmpDir, "main.py"), APP_FACTORY);
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py");
  });

  test("runs a file that imports FastAPI only for typing as a script", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "fastapi\n");
    await writeFile(
      join(tmpDir, "main.py"),
      "from fastapi import FastAPI\n\ndef describe(api: FastAPI) -> str:\n    return api.title\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toMatchObject({
      args: ["python", "main.py"],
      source: "main.py",
    });
  });
});

describe("detectDevCommand: Flask", () => {
  const FLASK_APP = "from flask import Flask\n\napp = Flask(__name__)\n";

  test("runs app.py through flask run", async () => {
    await writeFile(join(tmpDir, "app.py"), FLASK_APP);
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["python", "-m", "flask", "--app", "app:app", "run"],
      source: "app.py (Flask)",
    });
  });

  test("runs wsgi.py through flask run", async () => {
    const python = await touch(".venv", "bin", "python");
    await writeFile(join(tmpDir, "wsgi.py"), FLASK_APP);
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: [python, "-m", "flask", "--app", "wsgi:app", "run"],
      source: "wsgi.py (Flask)",
    });
  });

  test("detects an app factory from the declared dependency", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "Flask>=3\n");
    await writeFile(join(tmpDir, "app.py"), APP_FACTORY);
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["python", "-m", "flask", "--app", "app:app", "run"],
      source: "app.py (Flask)",
    });
  });

  test("serves a create_app factory with no top-level app", async () => {
    await writeFile(
      join(tmpDir, "app.py"),
      "from flask import Flask\n\ndef create_app():\n    app = Flask(__name__)\n    return app\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["python", "-m", "flask", "--app", "app:create_app", "run"],
      source: "app.py (Flask)",
    });
  });

  test("passes the Flask app variable to --app", async () => {
    await writeFile(
      join(tmpDir, "app.py"),
      "import flask\n\nserver = flask.Flask(__name__)\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      "python",
      "-m",
      "flask",
      "--app",
      "app:server",
      "run",
    ]);
  });

  test.each([
    ["a comment", "# app = Flask(__name__)\nprint('hi')\n"],
    ["a string", 'doc = "app = Flask(__name__)"\nprint(doc)\n'],
    ["a subclass", "app = MyFlask(__name__)\n"],
  ])("does not take Flask( in %s for a Flask app", async (_label, source) => {
    await writeFile(join(tmpDir, "app.py"), source);
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("app.py");
  });

  test("lets FLASK_APP pick the app in a Python project", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "flask\n");
    const result = await detectDevCommand(tmpDir, {
      env: { FLASK_APP: "myapp:create_app()" },
    });
    expect(result).toEqual({
      args: ["python", "-m", "flask", "run"],
      source: "FLASK_APP (Flask)",
    });
  });

  test("ignores FLASK_APP outside a Python project", async () => {
    await writeFile(join(tmpDir, "go.mod"), "module example.com/myapp");
    await writeFile(join(tmpDir, "main.go"), "// x\npackage main\n");
    const result = await detectDevCommand(tmpDir, {
      env: { FLASK_APP: "app" },
    });
    expect(result).toEqual({
      args: ["go", "run", "."],
      source: "go.mod",
    });
  });

  test("an app in app.py wins over FLASK_APP", async () => {
    await writeFile(
      join(tmpDir, "app.py"),
      "from fastapi import FastAPI\n\napp = FastAPI()\n",
    );
    const result = await detectDevCommand(tmpDir, {
      env: { FLASK_APP: "other" },
    });
    expect(result!.source).toBe("app.py (FastAPI)");
  });

  test("prefers the app in the file over declared dependencies", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "fastapi\nflask\n");
    await writeFile(join(tmpDir, "app.py"), FLASK_APP);
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("app.py (Flask)");
  });

  test("runs a wsgi.py with a __main__ block as a script", async () => {
    await writeFile(
      join(tmpDir, "wsgi.py"),
      `${FLASK_APP}\nif __name__ == "__main__":\n    app.run()\n`,
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({ args: ["python", "wsgi.py"], source: "wsgi.py" });
  });

  test("ignores a wsgi.py that is not Flask", async () => {
    await writeFile(join(tmpDir, "wsgi.py"), "application = make_app()\n");
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("manage.py still wins over Flask markers", async () => {
    await writeFile(join(tmpDir, "manage.py"), "#!/usr/bin/env python");
    await writeFile(join(tmpDir, "app.py"), FLASK_APP);
    const result = await detectDevCommand(tmpDir, {
      env: { FLASK_APP: "app" },
    });
    expect(result!.source).toBe("manage.py");
  });
});

describe("detectDevCommand: Python app scanning", () => {
  const PYPROJECT_FASTAPI = '[project]\ndependencies = ["fastapi"]\n';

  beforeEach(async () => {
    await writeFile(join(tmpDir, "pyproject.toml"), PYPROJECT_FASTAPI);
  });

  test.each([
    [
      "an annotated app that is not built",
      "from fastapi import FastAPI\n\napp: FastAPI | None = None\nprint(app)\n",
    ],
    ["an app that is a dict", 'app = {"name": "cli"}\nprint(app)\n'],
    [
      "an app in a docstring",
      '"""Usage:\n\napp = FastAPI()\n"""\nprint("hi")\n',
    ],
    [
      "an app in a single-quoted docstring",
      "'''\napp = FastAPI()\n'''\nprint('hi')\n",
    ],
    ["an app in a comment", "# app = FastAPI()\nprint('hi')\n"],
    [
      "an app compared, not assigned",
      "app = None\nif app == FastAPI():\n    pass\n",
    ],
  ])("runs %s as a script", async (_name, source) => {
    await writeFile(join(tmpDir, "main.py"), source);
    const result = await detectDevCommand(tmpDir);
    expect(result?.args).toEqual(["python", "main.py"]);
  });

  test("finds an app after a docstring that mentions one", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      '"""Run app = Flask() elsewhere."""\nfrom fastapi import FastAPI\n\napi = FastAPI(title="x")\n',
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      "python",
      "-m",
      "uvicorn",
      "main:api",
      "--reload",
    ]);
  });

  test("serves a FastAPI create_app factory with --factory", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      "from fastapi import FastAPI\n\ndef create_app():\n    api = FastAPI()\n    return api\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: [
        "python",
        "-m",
        "uvicorn",
        "main:create_app",
        "--factory",
        "--reload",
      ],
      source: "main.py (FastAPI)",
    });
  });

  test.each([
    ["a one-line factory", "def create_app(): return Flask(__name__)\n"],
    [
      "a factory with a multi-line signature",
      "def create_app(\n    config=None,\n):\n    return Flask(__name__)\n",
    ],
  ])("finds the framework in %s", async (_name, source) => {
    await writeFile(join(tmpDir, "pyproject.toml"), "[project]\n");
    await writeFile(
      join(tmpDir, "app.py"),
      `from flask import Flask\n\n${source}`,
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      "python",
      "-m",
      "flask",
      "--app",
      "app:create_app",
      "run",
    ]);
  });

  test("infers the framework of a local factory assigned to app", async () => {
    await rm(join(tmpDir, "pyproject.toml"));
    await writeFile(
      join(tmpDir, "app.py"),
      "from flask import Flask\n\ndef create_app():\n    return Flask(__name__)\n\napp = create_app()\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["python", "-m", "flask", "--app", "app:app", "run"],
      source: "app.py (Flask)",
    });
  });

  test("uses the declared framework for an imported factory", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      "from flask import Flask\nfrom myapp import create_app\n\ndef make_app():\n    return Flask(__name__)\n\napp = create_app()\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py (FastAPI)");
  });

  test("serves a make_app factory from the declared dependency", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      "from myapp.api import build\n\ndef make_app():\n    return build()\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      "python",
      "-m",
      "uvicorn",
      "main:make_app",
      "--factory",
      "--reload",
    ]);
  });

  test("prefers a top-level app over a factory", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      "from fastapi import FastAPI\n\ndef create_app():\n    return FastAPI()\n\napp = create_app()\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toContain("main:app");
    expect(result!.args).not.toContain("--factory");
  });

  test("ignores a factory nested in a class", async () => {
    await writeFile(join(tmpDir, "pyproject.toml"), "[project]\n");
    await writeFile(
      join(tmpDir, "main.py"),
      "class Builder:\n    def create_app(self):\n        return 1\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({ args: ["python", "main.py"], source: "main.py" });
  });

  test("hints when a file imports a framework but no app is found", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      "from fastapi import FastAPI\n\napp: FastAPI | None = None\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual(["python", "main.py"]);
    expect(result!.hint).toContain("local run -- python -m uvicorn main:app");
  });

  test("gives no hint for a plain script", async () => {
    await writeFile(join(tmpDir, "main.py"), "print('hi')\n");
    const result = await detectDevCommand(tmpDir);
    expect(result!.hint).toBeUndefined();
  });
});

describe("detectDevCommand: Python factory calls and signatures", () => {
  test.each([
    [
      "get_application()",
      "from myapp import get_application\n\napp = get_application()\n",
    ],
    ["build_app()", "from myapp import build_app\n\napp = build_app()\n"],
    [
      "a dotted factory with arguments",
      "from myapp import factories\n\napplication = factories.create_application(debug=True)\n",
    ],
  ])(
    "serves an app built by %s with the declared framework",
    async (_name, source) => {
      await writeFile(join(tmpDir, "requirements.txt"), "fastapi\n");
      await writeFile(join(tmpDir, "main.py"), source);
      const result = await detectDevCommand(tmpDir);
      expect(result!.source).toBe("main.py (FastAPI)");
      expect(result!.args[3]).toMatch(/^main:(app|application)$/);
    },
  );

  test("serves an app built by build_app() under Flask", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "flask\n");
    await writeFile(join(tmpDir, "app.py"), "app = build_app()\n");
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual([
      "python",
      "-m",
      "flask",
      "--app",
      "app:app",
      "run",
    ]);
  });

  test("still runs an app that is not a call as a script", async () => {
    await writeFile(join(tmpDir, "requirements.txt"), "fastapi\n");
    await writeFile(
      join(tmpDir, "main.py"),
      "app = settings.app\nprint(app)\n",
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual(["python", "main.py"]);
  });

  test("serves a factory whose parameters all have defaults", async () => {
    await writeFile(
      join(tmpDir, "main.py"),
      'from fastapi import FastAPI\n\ndef create_app(\n    config: dict | None = None,\n    *,\n    title="x, y",\n    **extra,\n):\n    return FastAPI(title=title)\n',
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toContain("--factory");
  });

  test.each([
    ["a required parameter", "def create_app(config):\n    return FastAPI()\n"],
    [
      "a required keyword-only parameter",
      "def create_app(*, settings):\n    return FastAPI()\n",
    ],
    ["an async factory", "async def create_app():\n    return FastAPI()\n"],
    ["a generic factory", "def create_app[T]():\n    return FastAPI()\n"],
    [
      "a required parameter with an = in its annotation",
      "def create_app(port: Annotated[int, Field(gt=0)]):\n    return FastAPI()\n",
    ],
  ])("runs a factory with %s as a script, with a hint", async (_name, body) => {
    await writeFile(
      join(tmpDir, "main.py"),
      `from fastapi import FastAPI\n\n${body}`,
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual(["python", "main.py"]);
    expect(result!.hint).toContain("create_app");
    expect(result!.hint).not.toContain("main:app");
  });
});

describe("detectDevCommand: Rust, Ruby, and PHP", () => {
  const CARGO = '[package]\nname = "app"\n';

  test("runs a Cargo.toml binary crate with cargo run", async () => {
    await writeFile(join(tmpDir, "Cargo.toml"), CARGO);
    await touch("src", "main.rs");
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["cargo", "run"],
      source: "Cargo.toml",
    });
  });

  test.each([
    ["src/bin/", CARGO, ["src", "bin", "server.rs"]],
    ["default-run", `${CARGO}default-run = "server"\n`, ["src", "lib.rs"]],
  ])("runs cargo run for a crate with %s", async (_name, toml, file) => {
    await writeFile(join(tmpDir, "Cargo.toml"), toml);
    await touch(...file);
    const result = await detectDevCommand(tmpDir);
    expect(result!.args).toEqual(["cargo", "run"]);
  });

  test("does not guess for a virtual Cargo workspace", async () => {
    await writeFile(
      join(tmpDir, "Cargo.toml"),
      '[workspace]\nmembers = ["server"]\n',
    );
    await touch("src", "main.rs");
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("does not guess for a library crate", async () => {
    await writeFile(join(tmpDir, "Cargo.toml"), CARGO);
    await touch("src", "lib.rs");
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("runs a Rack app with bundle exec rackup", async () => {
    await writeFile(join(tmpDir, "Gemfile"), 'gem "sinatra"\n');
    await writeFile(join(tmpDir, "config.ru"), "run App\n");
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["bundle", "exec", "rackup"],
      source: "config.ru (Rack)",
    });
  });

  test.each(["linux", "win32"] as const)(
    "runs a Rails app with ruby bin/rails server (%s)",
    async (platform) => {
      await writeFile(join(tmpDir, "Gemfile"), 'gem "rails"\n');
      await writeFile(join(tmpDir, "config.ru"), "run Rails.application\n");
      await touch("bin", "rails");
      const result = await detectDevCommand(tmpDir, { platform });
      expect(result).toEqual({
        args: ["ruby", "bin/rails", "server"],
        source: "bin/rails (Rails)",
      });
    },
  );

  test("runs Rails ahead of a package.json dev script", async () => {
    await writeFile(join(tmpDir, "Gemfile"), 'gem "rails"\n');
    await touch("bin", "rails");
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite" } }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("bin/rails (Rails)");
  });

  test("prefers a Ruby bin/dev in a Rails app", async () => {
    await writeFile(join(tmpDir, "Gemfile"), 'gem "rails"\n');
    await touch("bin", "rails");
    await writeFile(
      join(tmpDir, "bin", "dev"),
      '#!/usr/bin/env ruby\nexec "./bin/rails", "server", *ARGV\n',
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["ruby", "bin/dev"],
      source: "bin/dev (Rails)",
    });
  });

  test("runs a shell bin/dev with sh, but not on Windows", async () => {
    await writeFile(join(tmpDir, "Gemfile"), 'gem "rails"\n');
    await touch("bin", "rails");
    await writeFile(
      join(tmpDir, "bin", "dev"),
      "#!/usr/bin/env sh\nexec foreman start -f Procfile.dev\n",
    );
    const linux = await detectDevCommand(tmpDir);
    expect(linux!.args).toEqual(["sh", "bin/dev"]);
    const win32 = await detectDevCommand(tmpDir, { platform: "win32" });
    expect(win32!.args).toEqual(["ruby", "bin/rails", "server"]);
  });

  test("does not guess for a Gemfile alone", async () => {
    await writeFile(join(tmpDir, "Gemfile"), 'gem "rake"\n');
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("runs Laravel with php artisan serve, ahead of package.json", async () => {
    await writeFile(join(tmpDir, "artisan"), "#!/usr/bin/env php\n");
    await writeFile(join(tmpDir, "composer.json"), "{}");
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite" } }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["php", "artisan", "serve"],
      source: "artisan (Laravel)",
    });
  });

  test("runs Laravel's composer dev script when it has one", async () => {
    await writeFile(join(tmpDir, "artisan"), "#!/usr/bin/env php\n");
    await writeFile(
      join(tmpDir, "composer.json"),
      JSON.stringify({ scripts: { dev: ["npx concurrently ..."] } }),
    );
    const result = await detectDevCommand(tmpDir);
    expect(result).toEqual({
      args: ["composer", "run", "dev"],
      source: "composer.json dev (Laravel)",
    });
  });

  test("ignores an artisan directory", async () => {
    await mkdir(join(tmpDir, "artisan"));
    await writeFile(join(tmpDir, "composer.json"), "{}");
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("does not guess for composer.json without artisan", async () => {
    await writeFile(join(tmpDir, "composer.json"), "{}");
    const result = await detectDevCommand(tmpDir);
    expect(result).toBeNull();
  });

  test("a Python app wins over Cargo.toml", async () => {
    await writeFile(join(tmpDir, "Cargo.toml"), CARGO);
    await touch("src", "main.rs");
    await writeFile(join(tmpDir, "main.py"), "print('hi')\n");
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("main.py");
  });

  describe("a Compose file with no app of the project", () => {
    const DATABASES = `services:
  postgres:
    image: postgres:17
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./init:/docker-entrypoint-initdb.d
      - ./postgres.conf:/opt/postgres.conf:ro
      - ~/.pgpass:/root/.pgpass
      - { type: bind, source: ./logs, target: /var/log/postgresql }
  redis: { image: redis }
`;
    const DOCKER = ["docker", "compose", "up"];

    beforeEach(async () => {
      await writeFile(join(tmpDir, "postgres.conf"), "");
    });

    test("is skipped for the Makefile, and named", async () => {
      await writeFile(join(tmpDir, "compose.yaml"), DATABASES);
      expect(await detectDevCommand(tmpDir)).toBeNull();
      expect(await readComposeWithoutApp(tmpDir, {})).toEqual({
        filename: "compose.yaml",
        services: ["postgres", "redis"],
      });
      await writeFile(join(tmpDir, "Makefile"), "dev:\n\tnode server.js\n");
      expect((await detectDevCommand(tmpDir))!.args).toEqual(["make", "dev"]);
    });

    test.each([
      ["a build", "  web: { build: . }"],
      ["develop", "  web: { image: x, develop: { watch: [] } }"],
      ["mounted source", "  web: { image: node, volumes: ['.:/app'] }"],
      [
        "mounted source in the long form",
        "  web: { image: node, volumes: [{ type: bind, source: ./web, target: /app }] }",
      ],
      [
        "a mounted build that isn't there yet",
        "  web: { image: node, volumes: ['./dist:/app/dist:ro'] }",
      ],
      [
        "a mount from a variable",
        "  web: { image: node, volumes: ['${SRC:-.}:/app'] }",
      ],
      ["extends", "  web: { extends: { file: x.yaml, service: web } }"],
      ["include", "include: [other.yaml]"],
      ["YAML it can't read", "  web: ["],
      ["a tag it doesn't know", "  web: { image: !reset null }"],
    ])("still runs with %s", async (_, more) => {
      await writeFile(join(tmpDir, "compose.yaml"), `${DATABASES}${more}\n`);
      expect((await detectDevCommand(tmpDir))!.args).toEqual(DOCKER);
    });

    test("still runs when the override file has the app", async () => {
      await writeFile(join(tmpDir, "docker-compose.yml"), DATABASES);
      await writeFile(
        join(tmpDir, "docker-compose.override.yml"),
        "services: { redis: { ports: ['6379:6379'] } }",
      );
      expect(await detectDevCommand(tmpDir)).toBeNull();
      await writeFile(
        join(tmpDir, "docker-compose.override.yml"),
        "services: { web: { build: . } }",
      );
      expect((await detectDevCommand(tmpDir))!.args).toEqual(DOCKER);
    });

    test("still runs when a variable picks the files or profiles", async () => {
      await writeFile(join(tmpDir, "compose.yaml"), DATABASES);
      const env = { COMPOSE_PROFILES: "app" };
      expect((await detectDevCommand(tmpDir, { env }))!.args).toEqual(DOCKER);
      await writeFile(join(tmpDir, ".env"), "COMPOSE_FILE=other.yaml\n");
      expect((await detectDevCommand(tmpDir))!.args).toEqual(DOCKER);
    });
  });

  test("Cargo.toml wins over go.mod and compose", async () => {
    await writeFile(join(tmpDir, "Cargo.toml"), CARGO);
    await touch("src", "main.rs");
    await writeFile(join(tmpDir, "go.mod"), "module example.com/myapp");
    await writeFile(join(tmpDir, "main.go"), "// x\npackage main\n");
    await writeFile(join(tmpDir, "compose.yml"), "services: {}\n");
    const result = await detectDevCommand(tmpDir);
    expect(result!.source).toBe("Cargo.toml");
  });
});

describe("detectDevCommand: Makefile", () => {
  test.each([
    ["a plain rule", "dev:\n\tnpm run dev\n"],
    ["prerequisites", ".PHONY: dev\ndev: deps\n\tnpm run dev\n"],
    ["several targets", "start dev serve:\n\tnpm run dev\n"],
    ["a double-colon rule", "dev::\n\tnpm run dev\n"],
    ["CRLF line endings", "all:\r\n\techo\r\ndev:\r\n\tnpm run dev\r\n"],
  ])("runs make dev for %s", async (_name, makefile) => {
    await writeFile(join(tmpDir, "Makefile"), makefile);
    expect(await detectDevCommand(tmpDir, { env: {} })).toEqual({
      args: ["make", "dev"],
      source: "Makefile dev target",
    });
  });

  test.each([
    ["only .PHONY names it", ".PHONY: dev\nbuild:\n\ttrue\n"],
    ["it is a prerequisite", "all: dev\n\ttrue\n"],
    ["it is part of a name", "dev-server:\n\ttrue\nmy.dev:\n\ttrue\n"],
    ["it is a variable", "dev := 1\ndev ::= 1\ndev :::= 1\ndev = a:b\n"],
    ["it is a comment", "# dev: starts the app\nbuild:\n\ttrue\n"],
    ["it is in a recipe", "build:\n\tdev: x\n"],
  ])("finds nothing when %s", async (_name, makefile) => {
    await writeFile(join(tmpDir, "Makefile"), makefile);
    expect(await detectDevCommand(tmpDir)).toBeNull();
  });

  test("runs another target, and names the ones it runs side by side", async () => {
    await writeFile(
      join(tmpDir, "Makefile"),
      "run:\n\t$(MAKE) -j2 api web\napi:\n\tuvicorn app:app\nweb:\n\tnpm run dev\n",
    );
    expect(await detectDevCommand(tmpDir, { env: {} })).toEqual({
      args: ["make", "run"],
      source: "Makefile run target",
      makeProcesses: [
        { name: "api", command: "make api" },
        { name: "web", command: "make web" },
      ],
    });
  });

  test("reads the file make picks", async () => {
    await writeFile(join(tmpDir, "GNUmakefile"), "build:\n\ttrue\n");
    await writeFile(join(tmpDir, "Makefile"), "dev:\n\ttrue\n");
    expect(await detectDevCommand(tmpDir)).toBeNull();
  });

  test("finds nothing inside make, so a dev target can't run itself", async () => {
    await writeFile(join(tmpDir, "Makefile"), "dev:\n\tsentry local\n");
    const env = { MAKELEVEL: "1" };
    expect(await detectDevCommand(tmpDir, { env })).toBeNull();
  });

  test("comes after every other marker", async () => {
    await writeFile(join(tmpDir, "Makefile"), "dev:\n\tdocker compose up\n");
    await writeFile(join(tmpDir, "compose.yml"), "services: {}\n");
    expect((await detectDevCommand(tmpDir))!.source).toBe("compose.yml");
  });
});
