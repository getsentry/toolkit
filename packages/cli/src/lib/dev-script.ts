/** Auto-detect the project's development server command from filesystem markers. */

import { existsSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sentry } from "./app-identity.js";
import { logger } from "./logger.js";
import { findMakeTarget, type MakeProcess } from "./makefile.js";
import { isMapping } from "./utils.js";
import { whichSync } from "./which.js";

export type DetectedCommand = {
  /** The command args to pass to spawn. */
  args: string[];
  /** Human label for what was detected (e.g., "package.json scripts.dev"). */
  source: string;
  /** The package.json script that `args` runs. */
  script?: string;
  /** Advice to show when the command may not be what the user wants. */
  hint?: string;
  /**
   * Processes that do the same as `args`, a Makefile target that runs others
   * side by side.
   */
  makeProcesses?: MakeProcess[];
};

/** Ordered list of npm script names to look for in package.json. */
const SCRIPT_PRIORITY = [
  "dev",
  "develop",
  "serve",
  "start:dev",
  "start",
] as const;

/** Whitespace splitter — hoisted to avoid recreating on every call. */
const WHITESPACE_RE = /\s+/;

/**
 * Matches script values that use shell features (env-var assignments,
 * variable expansion, operators, redirects, quotes) which cannot be
 * tokenized by simple whitespace splitting and must be run via a shell.
 */
const SHELL_FEATURES_RE = /^[A-Za-z_]\w*=\S|&&|\|\||[|><;$"'`]/;

/** Inputs that `detectDevCommand` reads besides the filesystem. */
export type DetectOptions = {
  /** Env to read `VIRTUAL_ENV`, `FLASK_APP`, and `MAKELEVEL` from. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Platform that picks venv paths and the shell. Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
};

/**
 * Detect the project's dev command by inspecting filesystem markers in priority order.
 *
 * Detection priority:
 * 1. artisan (Laravel) and Gemfile with bin/rails (Rails), ahead of the
 *    package.json `dev` script that only starts their asset server
 * 2. package.json scripts (dev > develop > serve > start:dev > start)
 * 3. manage.py (Django)
 * 4. app.py, then main.py (FastAPI, Flask, or a plain Python script)
 * 5. wsgi.py (Flask, or a script with a `__main__` guard)
 * 6. FLASK_APP env var, in a project with a Python marker (Flask)
 * 7. Gemfile with config.ru (Rack)
 * 8. Cargo.toml with a binary target (Rust)
 * 9. go.mod with a main package next to it (Go)
 * 10. compose.yaml and the other default Compose file names (Docker Compose),
 *     unless it clearly has no app in it (see `readComposeWithoutApp`)
 * 11. Makefile with a `dev` target, or another that starts a server
 *
 * Python commands run the project's virtualenv interpreter when one exists,
 * even if it is not activated (see `findPython`).
 *
 * @param cwd - The project root directory to scan
 * @returns The detected command, or null if nothing was found
 */
export async function detectDevCommand(
  cwd: string,
  options: DetectOptions = {},
): Promise<DetectedCommand | null> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  let found: string | undefined;
  // Looked up on first use: the PATH lookup spawns a process.
  const python = () => (found ??= findPython(cwd, env, platform));
  const result =
    (await tryLaravel(cwd)) ??
    (await tryRails(cwd, platform)) ??
    (await tryPackageJson(cwd, platform)) ??
    tryDjango(cwd, python) ??
    (await tryPythonApp(cwd, "app.py", python, true)) ??
    (await tryPythonApp(cwd, "main.py", python, true)) ??
    (await tryPythonApp(cwd, "wsgi.py", python, false)) ??
    tryFlaskAppEnv(cwd, env, python) ??
    tryRack(cwd) ??
    (await tryCargo(cwd)) ??
    (await tryGoMod(cwd)) ??
    (await tryDockerCompose(cwd, env)) ??
    (await tryMakefile(cwd, env));
  return result;
}

/** Split a script value into spawn args, wrapping in a shell if needed. */
function parseScriptArgs(value: string, platform: NodeJS.Platform): string[] {
  const trimmed = value.trim();
  if (SHELL_FEATURES_RE.test(trimmed)) {
    return platform === "win32"
      ? ["cmd", "/c", trimmed]
      : ["sh", "-c", trimmed];
  }
  return trimmed.split(WHITESPACE_RE);
}

/** Try to detect a dev command from package.json scripts. */
async function tryPackageJson(
  cwd: string,
  platform: NodeJS.Platform,
): Promise<DetectedCommand | null> {
  try {
    const pkgPath = join(cwd, "package.json");
    const raw = await readFile(pkgPath, "utf-8").catch(() => null);
    if (raw === null) {
      return null;
    }
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    const scripts = pkg.scripts;
    if (!scripts || typeof scripts !== "object") {
      return null;
    }
    for (const name of SCRIPT_PRIORITY) {
      const value = scripts[name];
      if (typeof value === "string" && value.trim().length > 0) {
        const args = parseScriptArgs(value, platform);
        return {
          args,
          source: `package.json scripts.${name}`,
          script: name,
        };
      }
    }
    return null;
  } catch (error) {
    logger.debug("Failed to read package.json for dev script detection", error);
    return null;
  }
}

/** Returns the Python interpreter to run, found on first call. */
type PythonLookup = () => string;

/**
 * Find the Python to run: the project's virtualenv when it has one, so an
 * unactivated venv still gets its own packages. Checks `VIRTUAL_ENV`, then
 * `.venv/`, then `venv/`, and takes the first with an interpreter. Without a
 * venv, `python`, or `python3` when only that is on PATH (Ubuntu and Debian
 * ship no `python`). Falls back to `python` when neither is found, so the
 * not-found error names the usual command.
 */
function findPython(
  cwd: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): string {
  const [binDir, exe] =
    platform === "win32" ? ["Scripts", ".exe"] : ["bin", ""];
  for (const root of [
    env["VIRTUAL_ENV"],
    join(cwd, ".venv"),
    join(cwd, "venv"),
  ]) {
    if (!root) {
      continue;
    }
    const python = join(root, binDir, `python${exe}`);
    if (existsSync(python)) {
      return python;
    }
  }
  return whichSync("python") || !whichSync("python3") ? "python" : "python3";
}

/** Check for manage.py and return `python manage.py runserver`. */
function tryDjango(cwd: string, python: PythonLookup): DetectedCommand | null {
  if (!existsSync(join(cwd, "manage.py"))) {
    return null;
  }
  return {
    args: [python(), "manage.py", "runserver"],
    source: "manage.py",
  };
}

/** Files that mark a directory as a Python project. */
const PYTHON_MARKERS = [
  "app.py",
  "main.py",
  "wsgi.py",
  "pyproject.toml",
  "requirements.txt",
] as const;

/**
 * With `FLASK_APP` set, let `flask run` load the app it names. Only in a
 * Python project, so a `FLASK_APP` exported from a shell profile does not
 * take over a Go or Docker Compose project.
 */
function tryFlaskAppEnv(
  cwd: string,
  env: Record<string, string | undefined>,
  python: PythonLookup,
): DetectedCommand | null {
  if (
    !env["FLASK_APP"] ||
    !PYTHON_MARKERS.some((file) => existsSync(join(cwd, file)))
  ) {
    return null;
  }
  return {
    args: [python(), "-m", "flask", "run"],
    source: "FLASK_APP (Flask)",
  };
}

/** Matches `if __name__ == "__main__":`, a file that starts its own server. */
const MAIN_GUARD_RE = /^if\s+__name__\s*==\s*["']__main__["']\s*:/;

/** Captures a top-level assignment's variable and value, as `api` and `FastAPI()`. */
const ASSIGNMENT_RE = /^(\w+)\s*(?::[^=]+)?=(?!=)\s*(.*)$/;

/** Captures a `FastAPI(` or `Flask(` call, but not `MyFlask(` or `x.Flask(`. */
const FRAMEWORK_CALL_RE =
  /(?<![\w.])(?:(?:fastapi\.)?(FastAPI)|(?:flask\.)?(Flask))\(/;

/** Captures the function a value calls, as `myapp.get_application` in `myapp.get_application()`. */
const CALL_RE = /^([A-Za-z_][\w.]*)\s*\(/;

/**
 * Captures a top-level `def create_app` or `def make_app`: whether it is
 * `async`, its name, and the `(` or `[` that follows the name.
 */
const FACTORY_DEF_RE = /^(async\s+)?def\s+((?:create|make)_app)\s*([([])/;

/** Captures the framework a top-level import names, as `fastapi` in `from fastapi import FastAPI`. */
const FRAMEWORK_IMPORT_RE = /^(?:from|import)\s+(fastapi|flask)\b/;

/** One line of Python source, as `pythonLines` scans it. */
type PythonLine = {
  /** The line with comments removed and string contents blanked to `""`. */
  code: string;
  /** The line as written. */
  text: string;
  /** Whether the line starts at column 0 outside a multi-line string. */
  topLevel: boolean;
};

/**
 * Split Python source into lines, blanking strings and comments, so a
 * docstring or comment that mentions `app = FastAPI()` is not read as code.
 * Tracks triple-quoted strings across lines. Not a parser: bracket and
 * backslash continuations are not joined.
 */
function pythonLines(source: string): PythonLine[] {
  const lines: PythonLine[] = [];
  let quote: string | null = null;
  for (const text of source.split(/\r?\n/)) {
    // Known gap: a column-0 line inside an open bracket also counts as top level.
    const topLevel = quote === null && /^[^\s#]/.test(text);
    let code = "";
    let i = 0;
    while (i < text.length) {
      if (quote !== null) {
        if (text[i] === "\\") {
          i += 2;
        } else if (text.startsWith(quote, i)) {
          code += '""';
          i += quote.length;
          quote = null;
        } else {
          i += 1;
        }
        continue;
      }
      const char = text[i] as string;
      if (char === "#") {
        break;
      }
      if (char === '"' || char === "'") {
        const triple = char.repeat(3);
        quote = text.startsWith(triple, i) ? triple : char;
        i += quote.length;
        continue;
      }
      code += char;
      i += 1;
    }
    if (quote?.length === 1) {
      // A single-quoted string cannot span lines.
      code += '""';
      quote = null;
    }
    lines.push({ code, text, topLevel });
  }
  return lines;
}

/**
 * Detect a Python web app in `filename`.
 *
 * A file with a `__main__` guard starts its own server, so it always runs as
 * `python <file>`. Otherwise a FastAPI or Flask app has no code that serves
 * it, and `python <file>` would exit right away, so its server runs it:
 * uvicorn for FastAPI, `flask run` for Flask. Uvicorn rather than
 * `fastapi dev`, because plain `fastapi` installs a `fastapi` script that
 * fails without `fastapi[standard]`, and any venv that has fastapi-cli has
 * uvicorn too. An app factory runs with `uvicorn --factory`, or with
 * `flask --app`, which calls it.
 *
 * A file with no app runs as a script only when `runAsScript` is set, with a
 * hint when it imports FastAPI or Flask.
 */
async function tryPythonApp(
  cwd: string,
  filename: string,
  python: PythonLookup,
  runAsScript: boolean,
): Promise<DetectedCommand | null> {
  const source = await readFile(join(cwd, filename), "utf-8").catch(() => null);
  if (source === null) {
    return null;
  }
  const lines = pythonLines(source);
  const topLevel = lines.filter((line) => line.topLevel);
  const script: DetectedCommand = {
    args: [python(), filename],
    source: filename,
  };
  if (topLevel.some((line) => MAIN_GUARD_RE.test(line.text))) {
    return script;
  }
  const factory = localFactory(lines);
  const app = await findPythonApp(cwd, lines, factory);
  const module = filename.slice(0, -".py".length);
  if (!app) {
    if (!runAsScript) {
      return null;
    }
    const imported = topLevel
      .map((line) => FRAMEWORK_IMPORT_RE.exec(line.code)?.[1])
      .find(Boolean);
    if (factory && !factory.servable) {
      script.hint = `${filename} defines ${factory.name}, but local run can only serve a factory that is a plain \`def\` it can call with no arguments, so ${filename} runs as a script and may exit right away. To serve it, pass the command after --.`;
    } else if (imported) {
      const serve =
        imported === "fastapi"
          ? `${script.args[0]} -m uvicorn ${module}:app --reload`
          : `${script.args[0]} -m flask --app ${module}:app run`;
      script.hint = `${filename} imports ${imported} but no app was found, so it runs as a script and may exit right away. To serve it, pass the command, such as: ${sentry`local run -- ${serve}`}`;
    }
    return script;
  }
  const ref = `${module}:${app.name}`;
  let args: string[];
  if (app.framework === "Flask") {
    args = [python(), "-m", "flask", "--app", ref, "run"];
  } else {
    const factory = app.factory ? ["--factory"] : [];
    args = [python(), "-m", "uvicorn", ref, ...factory, "--reload"];
  }
  return { args, source: `${filename} (${app.framework})` };
}

/** A web framework `local run` knows how to serve. */
type PythonFramework = "FastAPI" | "Flask";

/** The app in a Python file, found by `findPythonApp`. */
type PythonApp = {
  /** Framework that serves it. */
  framework: PythonFramework;
  /** Top-level variable that holds the app, or the factory that builds it. */
  name: string;
  /** Whether `name` is a factory function rather than the app. */
  factory: boolean;
};

/** The framework that `match` from `FRAMEWORK_CALL_RE` names. */
function matchedFramework(match: RegExpExecArray): PythonFramework {
  return match[1] ? "FastAPI" : "Flask";
}

/**
 * Find the FastAPI or Flask app that `lines` define at top level, in order:
 * 1. a top-level assignment whose value is a `FastAPI(` or `Flask(` call;
 * 2. a top-level `app` or `application` built by a call, such as
 *    `create_app()` or `myapp.get_application()`, with the framework that
 *    `factory` builds when the call is to it, or else the one the project
 *    declares;
 * 3. `factory`, when uvicorn or Flask can call it, with the framework its
 *    body builds, or else the one the project declares.
 */
async function findPythonApp(
  cwd: string,
  lines: PythonLine[],
  factory: PythonFactory | null,
): Promise<PythonApp | null> {
  let factoryCall: { name: string; callee: string } | undefined;
  for (const line of lines) {
    const assignment = line.topLevel ? ASSIGNMENT_RE.exec(line.code) : null;
    if (!assignment) {
      continue;
    }
    const [, name = "", value = ""] = assignment;
    const call = FRAMEWORK_CALL_RE.exec(value);
    if (call?.index === 0) {
      return { framework: matchedFramework(call), name, factory: false };
    }
    const callee = CALL_RE.exec(value)?.[1];
    if ((name === "app" || name === "application") && callee) {
      factoryCall ??= { name, callee };
    }
  }
  if (factoryCall) {
    const built =
      factoryCall.callee === factory?.name ? factory.framework : null;
    const framework = built ?? (await declaredFramework(cwd));
    return framework
      ? { framework, name: factoryCall.name, factory: false }
      : null;
  }
  if (!factory?.servable) {
    return null;
  }
  const framework = factory.framework ?? (await declaredFramework(cwd));
  return framework ? { framework, name: factory.name, factory: true } : null;
}

/** A top-level `create_app` or `make_app` function, found by `localFactory`. */
type PythonFactory = {
  name: string;
  /** Framework its body builds, or null when it builds neither. */
  framework: PythonFramework | null;
  /**
   * Whether uvicorn `--factory` and `flask --app` can call it: a plain,
   * non-generic `def` whose parameters are all optional.
   */
  servable: boolean;
};

/** The first top-level `def create_app` or `def make_app` in `lines`. */
function localFactory(lines: PythonLine[]): PythonFactory | null {
  const start = lines.findIndex(
    (line) => line.topLevel && FACTORY_DEF_RE.test(line.code),
  );
  if (start === -1) {
    return null;
  }
  const [, isAsync, name = "", bracket] =
    FACTORY_DEF_RE.exec(lines[start]?.code ?? "") ?? [];
  // The body runs to the next top-level statement. A `)` at column 0 still
  // belongs to a signature that spans lines.
  const end = lines.findIndex(
    (line, i) => i > start && line.topLevel && !/^\)|^\s*$/.test(line.code),
  );
  const body = lines.slice(start, end === -1 ? undefined : end);
  const call = body
    .map((line) => FRAMEWORK_CALL_RE.exec(line.code))
    .find(Boolean);
  const code = body.map((line) => line.code).join("\n");
  const params = code.slice(code.indexOf("(", code.indexOf(name)) + 1);
  return {
    name,
    framework: call ? matchedFramework(call) : null,
    servable: !isAsync && bracket === "(" && allParamsOptional(params),
  };
}

/**
 * Whether every parameter in `params`, the text after a signature's `(`,
 * has a default or is `*args`, `**kwargs`, or a bare `*` or `/`. Only a
 * comma or `=` outside brackets counts, so `Annotated[int, Field(gt=0)]` is
 * still a required parameter. Strings are already blanked.
 */
function allParamsOptional(params: string): boolean {
  let depth = 0;
  let param = "";
  let hasDefault = false;
  for (const char of params) {
    if (depth === 0 && (char === "," || char === ")")) {
      const trimmed = param.trim();
      if (
        trimmed &&
        !trimmed.startsWith("*") &&
        trimmed !== "/" &&
        !hasDefault
      ) {
        return false;
      }
      if (char === ")") {
        return true;
      }
      param = "";
      hasDefault = false;
      continue;
    }
    if (depth === 0 && char === "=") {
      hasDefault = true;
    }
    if ("([{".includes(char)) {
      depth += 1;
    } else if (")]}".includes(char)) {
      depth -= 1;
    }
    param += char;
  }
  return false;
}

/**
 * The web framework that pyproject.toml or requirements.txt declares, or
 * null when they declare neither or both.
 */
async function declaredFramework(cwd: string): Promise<PythonFramework | null> {
  const [pyproject, requirements] = await Promise.all(
    ["pyproject.toml", "requirements.txt"].map((file) =>
      readFile(join(cwd, file), "utf-8").catch(() => ""),
    ),
  );
  const names = new Set([
    ...pyprojectDependencies(pyproject ?? ""),
    ...requirementsDependencies(requirements ?? ""),
  ]);
  const hasFastapi = names.has("fastapi");
  const hasFlask = names.has("flask");
  if (hasFastapi === hasFlask) {
    return null;
  }
  return hasFastapi ? "FastAPI" : "Flask";
}

/** Captures the package name at the start of a requirement, as `flask` in `Flask[async]>=3`. */
const REQUIREMENT_NAME_RE = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/;

/** Captures each quoted string on a TOML line. */
const TOML_STRING_RE = /["']([^"']*)["']/g;

/** Captures a TOML table header, as `tool.poetry.dependencies`. */
const TOML_TABLE_RE = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}$/;

/** Captures a TOML key that opens an array, and the rest of the line. */
const TOML_ARRAY_KEY_RE = /^["']?([\w.-]+)["']?\s*=\s*\[(.*)$/;

/** Captures a TOML key, as `flask` in `flask = "^3"`. */
const TOML_KEY_RE = /^["']?([\w.-]+)["']?\s*=/;

/** Poetry tables whose keys are package names. */
const POETRY_DEPENDENCY_TABLE_RE =
  /^tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies$/;

/** Lowercased package name of a requirement string (PEP 508), or null. */
function requirementName(requirement: string): string | null {
  const name = REQUIREMENT_NAME_RE.exec(requirement)?.[1];
  return name ? name.toLowerCase().replace(/[-_.]+/g, "-") : null;
}

/** Package names that requirements.txt lists, skipping comments and options. */
function requirementsDependencies(contents: string): string[] {
  return contents
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter((line) => line && !line.startsWith("-"))
    .map(requirementName)
    .filter((name): name is string => name !== null);
}

/**
 * Whether a TOML array under `table.key` lists dependencies: PEP 621
 * `project.dependencies` and `project.optional-dependencies`, and PEP 735
 * `dependency-groups`.
 */
function isDependencyArray(table: string, key: string): boolean {
  return (
    (table === "project" && key === "dependencies") ||
    table === "project.optional-dependencies" ||
    table === "dependency-groups"
  );
}

/** Whether a TOML line closes an array, ignoring `]` in strings such as `"fastapi[standard]"`. */
function closesArray(line: string): boolean {
  return line.replace(TOML_STRING_RE, "").includes("]");
}

/**
 * Package names that pyproject.toml declares as dependencies, from PEP 621
 * and PEP 735 arrays and Poetry dependency tables. A line-based read, not a
 * TOML parser: it skips other keys such as `keywords = ["flask"]`.
 */
function pyprojectDependencies(contents: string): string[] {
  const names: string[] = [];
  const addStrings = (text: string) => {
    for (const [, value] of text.matchAll(TOML_STRING_RE)) {
      const name = requirementName(value ?? "");
      if (name) {
        names.push(name);
      }
    }
  };
  let table = "";
  let inArray = false;
  for (const raw of contents.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (inArray) {
      addStrings(line);
      inArray = !closesArray(line);
      continue;
    }
    const header = TOML_TABLE_RE.exec(line)?.[1];
    if (header) {
      table = header;
      continue;
    }
    if (POETRY_DEPENDENCY_TABLE_RE.test(table)) {
      const key = TOML_KEY_RE.exec(line)?.[1];
      const name = key ? requirementName(key) : null;
      if (name) {
        names.push(name);
      }
      continue;
    }
    const array = TOML_ARRAY_KEY_RE.exec(line);
    if (array?.[1] && isDependencyArray(table, array[1])) {
      const rest = array[2] ?? "";
      addStrings(rest);
      inArray = !closesArray(rest);
    }
  }
  return names;
}

/**
 * Check for an `artisan` file (Laravel). Runs `composer run dev` when
 * composer.json has a `dev` script, which the Laravel skeleton uses to start
 * the server, queue, logs, and Vite together, or else `php artisan serve`.
 */
async function tryLaravel(cwd: string): Promise<DetectedCommand | null> {
  if (!isFile(join(cwd, "artisan"))) {
    return null;
  }
  const composer = await readFile(join(cwd, "composer.json"), "utf-8").catch(
    () => null,
  );
  if (composer !== null && hasComposerDevScript(composer)) {
    return {
      args: ["composer", "run", "dev"],
      source: "composer.json dev (Laravel)",
    };
  }
  return { args: ["php", "artisan", "serve"], source: "artisan (Laravel)" };
}

/** Whether composer.json source declares `scripts.dev`. */
function hasComposerDevScript(source: string): boolean {
  try {
    const parsed: unknown = JSON.parse(source);
    const scripts =
      typeof parsed === "object" && parsed !== null && "scripts" in parsed
        ? parsed.scripts
        : null;
    return typeof scripts === "object" && scripts !== null && "dev" in scripts;
  } catch (error) {
    logger.debug(
      "Failed to parse composer.json for dev script detection",
      error,
    );
    return false;
  }
}

/**
 * Check for a Gemfile with `bin/rails` (Rails). Prefers `bin/dev`, which
 * newer Rails apps use to start the server with their asset watchers.
 * Scripts run through their interpreter, so a lost exec bit or Windows,
 * which cannot run extensionless scripts, still works. A shell `bin/dev`
 * (foreman) is skipped on Windows.
 */
async function tryRails(
  cwd: string,
  platform: NodeJS.Platform,
): Promise<DetectedCommand | null> {
  if (
    !(existsSync(join(cwd, "Gemfile")) && isFile(join(cwd, "bin", "rails")))
  ) {
    return null;
  }
  const dev = await readFile(join(cwd, "bin", "dev"), "utf-8").catch(
    () => null,
  );
  if (dev !== null) {
    const shell = shebangShell(dev);
    if (!shell) {
      return {
        args: ["ruby", "bin/dev"],
        source: "bin/dev (Rails)",
      };
    }
    if (platform !== "win32") {
      return {
        args: [shell, "bin/dev"],
        source: "bin/dev (Rails)",
      };
    }
  }
  return {
    args: ["ruby", "bin/rails", "server"],
    source: "bin/rails (Rails)",
  };
}

/**
 * The shell, `sh` or `bash`, that a script's shebang names, as in
 * `#!/usr/bin/env sh` or `#!/bin/bash`, or undefined for any other script.
 */
function shebangShell(script: string): "sh" | "bash" | undefined {
  if (!script.startsWith("#!")) {
    return;
  }
  const [program = "", arg = ""] = (script.split("\n", 1)[0] ?? "")
    .slice(2)
    .trim()
    .split(WHITESPACE_RE);
  const name = (program.endsWith("/env") ? arg : program).split("/").pop();
  return name === "sh" || name === "bash" ? name : undefined;
}

/**
 * Check for a Gemfile with config.ru and return `bundle exec rackup`.
 * Rack 3 and Sinatra 4 moved `rackup` into the `rackup` gem, which the
 * Gemfile must then list.
 */
function tryRack(cwd: string): DetectedCommand | null {
  if (
    !(existsSync(join(cwd, "Gemfile")) && existsSync(join(cwd, "config.ru")))
  ) {
    return null;
  }
  return {
    args: ["bundle", "exec", "rackup"],
    source: "config.ru (Rack)",
  };
}

/**
 * Check for a Cargo.toml package with a binary target and return
 * `cargo run`. A virtual workspace (no `[package]`) or a library-only crate
 * has nothing for `cargo run` to start.
 */
async function tryCargo(cwd: string): Promise<DetectedCommand | null> {
  const manifest = await readFile(join(cwd, "Cargo.toml"), "utf-8").catch(
    () => null,
  );
  if (manifest === null || !CARGO_PACKAGE_RE.test(manifest)) {
    return null;
  }
  const hasBinary =
    CARGO_BINARY_RE.test(manifest) ||
    existsSync(join(cwd, "src", "main.rs")) ||
    existsSync(join(cwd, "src", "bin"));
  return hasBinary ? { args: ["cargo", "run"], source: "Cargo.toml" } : null;
}

/** Matches the `[package]` table header of a Cargo.toml. */
const CARGO_PACKAGE_RE = /^\s*\[package\]/m;

/** Matches a Cargo.toml `default-run` key or `[[bin]]` target. */
const CARGO_BINARY_RE = /^\s*(?:default-run\s*=|\[\[bin\]\])/m;

/** Whether `path` exists and is a regular file. */
function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** Matches the first line of code in a Go file that `go run` can start. */
const GO_MAIN_RE = /^package main\b/m;

/** Matches the build tag of a Go script that isn't part of its package. */
const GO_IGNORE_RE = /^\/\/(?:go:build| ?\+build) ignore\b/m;

/**
 * Check for a go.mod with a main package next to it and return `go run .`.
 * A library, or a module with its commands in `cmd/`, has none.
 */
async function tryGoMod(cwd: string): Promise<DetectedCommand | null> {
  if (!existsSync(join(cwd, "go.mod"))) {
    return null;
  }
  const files = (await readdir(cwd)).filter(
    (name) => name.endsWith(".go") && !name.endsWith("_test.go"),
  );
  const sources = await Promise.all(
    files.map((name) =>
      readFile(join(cwd, name), "utf-8").catch((error: unknown) => {
        logger.debug(`Failed to read ${name}`, error);
        return "";
      }),
    ),
  );
  return sources.some(
    (source) => GO_MAIN_RE.test(source) && !GO_IGNORE_RE.test(source),
  )
    ? { args: ["go", "run", "."], source: "go.mod" }
    : null;
}

/** The file names `docker compose` reads by default, in its own order. */
export const COMPOSE_FILENAMES = [
  "compose.yaml",
  "compose.yml",
  "docker-compose.yml",
  "docker-compose.yaml",
] as const;

/** The files it adds to its default one, in its own order. */
const COMPOSE_OVERRIDE_FILENAMES = [
  "compose.override.yml",
  "compose.override.yaml",
  "docker-compose.override.yml",
  "docker-compose.override.yaml",
] as const;

/** Variables that change which files Compose reads or what it starts. */
const COMPOSE_VARIABLES = ["COMPOSE_FILE", "COMPOSE_PROFILES"] as const;

/** Container paths where images keep their data and config, not an app. */
const NO_APP_TARGET_RE =
  /^\/(?:bitnami|data|docker-entrypoint[^/]*|etc|var\/lib|var\/log|usr\/local\/etc)(?:\/|$)/;

/**
 * Whether a service's volume can be the project's source: a path of the
 * project, other than a file, in no place for data or config. The folder can
 * be missing, such as one for a build.
 */
function mountsSource(cwd: string, volume: unknown): boolean {
  // An option such as `ro` can follow the target.
  const [source = "", target = ""] = isMapping(volume)
    ? [volume["source"], volume["target"]].map((path) =>
        typeof path === "string" ? path : "",
      )
    : String(volume).split(/:(?![-?+])/);
  return (
    !NO_APP_TARGET_RE.test(target) &&
    (source.includes("$") ||
      (source.startsWith(".") && !isFile(join(cwd, source))))
  );
}

/** What a Compose file starts, when no app of the project is part of it. */
export type ComposeWithoutApp = { filename: string; services: string[] };

/**
 * Read the default Compose file when all it starts is things like databases.
 * Undefined when a service may be an app of the project, because the project
 * builds it or it gets the project's source, and in any doubt.
 */
export async function readComposeWithoutApp(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<ComposeWithoutApp | undefined> {
  const inCwd = (names: readonly string[]) =>
    names.find((name) => existsSync(join(cwd, name)));
  const filename = inCwd(COMPOSE_FILENAMES);
  if (!filename || COMPOSE_VARIABLES.some((name) => env[name])) {
    return undefined;
  }
  const override = inCwd(COMPOSE_OVERRIDE_FILENAMES);
  try {
    const dotenv = existsSync(join(cwd, ".env"))
      ? await readFile(join(cwd, ".env"), "utf-8")
      : "";
    if (COMPOSE_VARIABLES.some((name) => dotenv.includes(`${name}=`))) {
      return undefined;
    }
    // Loaded only for a project that has a file.
    const { parse } = await import("@std/yaml/parse");
    const names = new Set<string>();
    for (const name of override ? [filename, override] : [filename]) {
      // oxlint-disable-next-line no-await-in-loop -- at most two files
      const file = parse(await readFile(join(cwd, name), "utf-8"));
      const services = isMapping(file) && !file["include"] && file["services"];
      if (!isMapping(services)) {
        return undefined;
      }
      for (const [service, fields] of Object.entries(services)) {
        if (
          !isMapping(fields) ||
          fields["build"] ||
          fields["develop"] ||
          fields["extends"] ||
          [fields["volumes"] ?? []]
            .flat()
            .some((volume) => mountsSource(cwd, volume))
        ) {
          return undefined;
        }
        names.add(service);
      }
    }
    return names.size > 0 ? { filename, services: [...names] } : undefined;
  } catch (error) {
    logger.debug(`Failed to read ${filename}`, error);
    return undefined;
  }
}

/** Check for a file that `docker compose` reads by default. */
async function tryDockerCompose(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<DetectedCommand | null> {
  const filename = COMPOSE_FILENAMES.find((name) =>
    existsSync(join(cwd, name)),
  );
  return filename && !(await readComposeWithoutApp(cwd, env))
    ? { args: ["docker", "compose", "up"], source: filename }
    : null;
}

/** The file names `make` reads by default, in its own order. */
const MAKEFILE_NAMES = ["GNUmakefile", "makefile", "Makefile"] as const;

/**
 * Check for a Makefile with a target that starts the project. Reads only the file `make` would
 * pick, and not the files it includes. Finds nothing inside a `make` run,
 * which sets `MAKELEVEL`: a `dev` target that starts `sentry local` would
 * otherwise run itself without end.
 */
async function tryMakefile(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<DetectedCommand | null> {
  if (env["MAKELEVEL"]) {
    return null;
  }
  const filename = MAKEFILE_NAMES.find((name) => existsSync(join(cwd, name)));
  if (!filename) {
    return null;
  }
  try {
    const found = findMakeTarget(await readFile(join(cwd, filename), "utf-8"));
    return found
      ? {
          args: ["make", found.target],
          source: `Makefile ${found.target} target`,
          ...(found.processes && { makeProcesses: found.processes }),
        }
      : null;
  } catch (error) {
    logger.debug(`Failed to read ${filename} for target detection`, error);
    return null;
  }
}
