/**
 * Find what a Makefile starts for development.
 *
 * Reads the file as text. `make -n` and `make -p` would answer more, but both
 * run the file's `$(shell ...)` calls.
 */

/** Target names to look for, in order. */
const DEV_TARGETS = [
  "dev",
  "start",
  "serve",
  "server",
  "runserver",
  "run-dev",
  "dev-server",
  "develop",
  "run",
  "up",
] as const;

type Rule = {
  prerequisites: string[];
  recipe: string[];
  /** Whether make may see it differently, such as one inside an `ifdef`. */
  unclear: boolean;
};

type Makefile = {
  rules: Map<string, Rule>;
  /** Whether rules can come from an included file or a variable. */
  hasHiddenRules: boolean;
};

/** Captures a rule's targets and what follows the colon, but no `dev := 1`. */
const RULE_RE = /^([^\s:#=][^:#=]*)::?(?!:*=)(.*)$/;

/** Matches an include, except of a `.env` file, which only sets variables. */
const INCLUDE_RE = /^\s*[-s]?include\s+(?!\.env\S*\s*$)/;

/**
 * Matches a line such as `$(APPS): install` or `$(eval ...)`, which can add to
 * any rule. Not `$(BIN)/tool: go.mod`, which names a file, or `$(info ...)`.
 */
const VARIABLE_RULE_RE = /^\s*\$[({](?!(?:info|warning|error)\s|\w+[)}]\/)/;

function parseMakefile(source: string): Makefile {
  const rules: Makefile["rules"] = new Map();
  let hasHiddenRules = false;
  let current: Rule[] = [];
  let conditionals = 0;
  const lines = source
    .replace(/\r\n/g, "\n")
    .replace(/\\\n[ \t]*/g, " ")
    .replace(/^define\b[\s\S]*?^endef/gm, "")
    .split("\n");
  for (const line of lines) {
    if (line.startsWith("\t") && current.length > 0) {
      for (const rule of current) {
        rule.recipe.push(line.trim());
        rule.unclear ||= conditionals > 0;
      }
      continue;
    }
    const text = line.replace(/(?<!\\)#.*$/, "");
    if (/^\s*if(?:n?eq|n?def)\b/.test(text)) {
      conditionals += 1;
    } else if (/^\s*endif\b/.test(text)) {
      conditionals -= 1;
    } else if (INCLUDE_RE.test(text) || VARIABLE_RULE_RE.test(text)) {
      hasHiddenRules = true;
    }
    const [, targets, rest = ""] = RULE_RE.exec(text) ?? [];
    if (!targets) {
      continue;
    }
    const [prerequisites = "", ...inline] = rest.split(";");
    // `dev: PORT = 3000` sets a variable for the target and what it needs.
    const setsVariable = prerequisites.includes("=");
    current = words(targets).map((target) => {
      const rule = rules.get(target) ?? {
        prerequisites: [],
        recipe: [],
        unclear: false,
      };
      rules.set(target, rule);
      rule.unclear ||=
        setsVariable || conditionals > 0 || rule.recipe.length > 0;
      if (!setsVariable) {
        rule.prerequisites.push(...words(prerequisites));
        rule.recipe.push(...inline.map((command) => command.trim()));
      }
      return rule;
    });
  }
  return { rules, hasHiddenRules };
}

function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** What can come before a command's program, such as `PORT=1 poetry run`. */
const COMMAND_PREFIX_RE =
  /^(?:[@+({\s-]|[A-Za-z_]\w*=\S*\s|\$[({](?!\w*(?:COMPOSE|DC))[^)}]*[)}]\s+(?:-m\s)?|(?:exec|env|sudo|time|npx|pnpx|bunx|uvx|bundle exec|(?:uv|poetry|pipenv|pdm|hatch|rye) run)\s+(?:-\S+\s+)*|(?:\S*\/)?python[\d.]*\s+-m\s)*/;

/** Commands that start a server and stay with it, after their prefix. */
const SERVER_COMMAND_RE = new RegExp(
  `^(?:\\S*/)?(?:${[
    "(?:npm|pnpm|yarn|bun|deno|turbo|nx)\\s(?:.*\\s)?(?:dev|develop|serve|start)(?![\\w-])",
    "(?:next|nuxt|nuxi|astro|wrangler)\\s+(?:dev|start)\\b",
    "vite(?!\\S|\\s+(?:build|preview))",
    "webpack(?:-dev-server|\\s+serve)\\b",
    "(?:nodemon|concurrently|uvicorn|gunicorn|hypercorn|daphne|granian|rackup|puma|air)(?!\\S)",
    "(?:node|tsx|ts-node)\\s(?:.*\\s)?(?:watch\\b|--watch\\b|(?:\\S*/)?(?:app|index|main|server)\\.[cm]?[jt]s\\b)",
    "(?:python[\\d.]*\\s+(?:-\\w\\s+)*)?(?:\\S*/)?(?:manage\\.py\\s+runserver|(?:app|main|server|wsgi)\\.py\\b)",
    "(?:flask|fastapi|streamlit)\\s(?:.*\\s)?(?:run|dev)\\b",
    "php\\s+(?:artisan\\s+serve\\b|-S\\s)",
    "composer\\s+(?:run\\s+)?dev\\b",
    "rails\\s+s(?:erver)?\\b",
    "(?:foreman|honcho|overmind)\\s+(?:start|s)\\b",
    "(?:go|dotnet)\\s+(?:run|watch)\\b",
    "cargo\\s+(?:run|watch)\\b",
    "mix\\s+phx\\.server\\b",
    "(?:mvnw?|gradlew?)\\s(?:.*\\s)?(?:spring-boot:run|bootRun)\\b",
    // Not one that leaves its containers in the background.
    "(?:docker(?:-|\\s+)compose|\\$[({]\\w*(?:COMPOSE|DC)\\w*[)}])\\s(?:.*\\s)?up(?!\\S)(?!.*\\s(?:-d|--detach|--wait)(?!\\S))",
  ].join("|")})|^(?:\\S+\\s+)?(?:\\./)?bin/dev\\b`,
);

type MakeCall = { targets: string[]; jobs: number };

/** Read a command that only runs targets of the same Makefile. */
function parseMakeCall(command: string): MakeCall | undefined {
  const [, args] =
    /^[@+\s]*(?:\$[({]MAKE[)}]|make)\s+(.*)$/.exec(command) ?? [];
  // `-j` takes its number with or without a space, and has no limit without.
  const [, before = "", jobs, after = ""] =
    /^(.*?)(?:(?:^|\s)(?:-j|--jobs)(?:[ =]?(\d+))?(?=\s|$)(.*))?$/.exec(
      args ?? "",
    ) ?? [];
  const parallel = args !== undefined && before.length < args.length;
  const targets = words(`${before} ${after}`).filter(
    (word) => word !== "-s" && word !== "--no-print-directory",
  );
  return targets.length > 0 && targets.every((name) => TARGET_RE.test(name))
    ? { targets, jobs: parallel ? Number(jobs ?? Infinity) : 1 }
    : undefined;
}

/** A target that needs no quotes, and so no option, path, or variable. */
const TARGET_RE = /^\w[\w.-]*$/;

/** Whether a target, or one that it runs, starts a known server. */
function startsServer(
  makefile: Makefile,
  target: string,
  seen = new Set<string>(),
): boolean {
  const rule = makefile.rules.get(target);
  if (!rule || seen.has(target)) {
    return false;
  }
  seen.add(target);
  const starts = (name: string) => startsServer(makefile, name, seen);
  return (
    rule.prerequisites.some(starts) ||
    rule.recipe.some((line) => {
      const commands = line.replace(/"[^"]*"|'[^']*'/g, '""').split(/&&|[;|&]/);
      const here = !commands.some((command) => /^[@(\s-]*cd\s/.test(command));
      return commands.some(
        (command) =>
          SERVER_COMMAND_RE.test(command.replace(COMMAND_PREFIX_RE, "")) ||
          (here && parseMakeCall(command)?.targets.some(starts)),
      );
    })
  );
}

/**
 * All that make builds before a target, and the target. Undefined when the
 * Makefile's text doesn't tell.
 */
function buildSet(
  rules: Makefile["rules"],
  target: string,
  found = new Set<string>(),
): Set<string> | undefined {
  if (found.has(target)) {
    return found;
  }
  found.add(target);
  const rule = rules.get(target);
  const known =
    !target.includes("$") &&
    !rule?.unclear &&
    (rule?.prerequisites ?? []).every((name) => buildSet(rules, name, found));
  return known ? found : undefined;
}

/** Matches a line that only prints, and runs nothing to find out what. */
const ECHO_RE =
  /^@?echo\b(?!.*(?:`|\$\$|\$[({]shell\b))(?:"[^"]*"|'[^']*'|[^"';&|<>])*$/;

/** Matches a `&` that leaves a command in the background. */
const BACKGROUND_RE = /(?<![&>])&(?![&>\d])/;

/**
 * The targets that a target runs side by side, when each can be its own
 * `make <target>` with the same result: from `$(MAKE) -j api web` as its only
 * command, or from two or more servers as prerequisites and no command. Not
 * when two of them need the same target, which would then run twice at once.
 */
function parallelTargets(
  makefile: Makefile,
  target: string,
): string[] | undefined {
  const { rules, hasHiddenRules } = makefile;
  const rule = rules.get(target);
  if (!rule || rule.unclear || hasHiddenRules || rules.has(".NOTPARALLEL")) {
    return;
  }
  const recipe = rule.recipe.filter((line) => !ECHO_RE.test(line));
  let targets: string[] = [];
  if (recipe.length === 0) {
    // make would wait for the first server to end. One that goes to the
    // background doesn't need to run beside the others.
    const allStay = rule.prerequisites.every(
      (name) =>
        startsServer(makefile, name) &&
        !rules.get(name)?.recipe.some((line) => BACKGROUND_RE.test(line)),
    );
    targets = allStay ? rule.prerequisites : [];
  } else if (recipe.length === 1 && rule.prerequisites.length === 0) {
    const call = parseMakeCall(recipe[0] ?? "");
    targets = call && call.jobs >= call.targets.length ? call.targets : [];
  }
  if (
    targets.length < 2 ||
    !targets.every((name) => TARGET_RE.test(name) && rules.has(name))
  ) {
    return;
  }
  const sets = targets.map((name) => buildSet(rules, name));
  const all = new Set(sets.flatMap((set) => [...(set ?? [])]));
  const total = sets.reduce((sum, set) => sum + (set?.size ?? Infinity), 0);
  return total === all.size ? targets : undefined;
}

/**
 * The target that starts the project, and the targets it runs side by side,
 * if any. `dev` always counts; other names only when they start a server,
 * since `run` and `start` often do something else.
 */
export function findMakeTarget(
  source: string,
): { target: string; parallel: string[] | undefined } | undefined {
  const makefile = parseMakefile(source);
  const target = DEV_TARGETS.find(
    (name) =>
      makefile.rules.has(name) &&
      (name === "dev" || startsServer(makefile, name)),
  );
  return target
    ? { target, parallel: parallelTargets(makefile, target) }
    : undefined;
}
