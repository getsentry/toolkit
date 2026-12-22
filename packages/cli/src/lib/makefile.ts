/**
 * Find what a Makefile starts for development.
 *
 * `grammar/makefile.pegjs` reads the file as text. `make -n` and `make -p`
 * would answer more, but both run the file's `$(shell ...)` calls.
 */

import {
  type MakefileCommand,
  type MakefileRecipeLine,
  parse,
} from "../generated/makefile-grammar.js";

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
  recipe: MakefileRecipeLine[];
  /** Whether make may see it differently, such as one inside an `ifdef`. */
  unclear: boolean;
};

type Makefile = {
  rules: Map<string, Rule>;
  /** Whether rules can come from an included file or a variable. */
  hasHiddenRules: boolean;
};

function parseMakefile(source: string): Makefile {
  const rules: Makefile["rules"] = new Map();
  let hasHiddenRules = false;
  let conditionals = 0;
  for (const line of parse(source)) {
    if (line.type === "hidden") {
      hasHiddenRules = true;
      continue;
    }
    if (line.type !== "rule") {
      conditionals += line.type === "if" ? 1 : -1;
      continue;
    }
    const recipe: MakefileRecipeLine[] = [];
    let unclear = line.unclear || conditionals > 0;
    for (const part of line.body) {
      if (part.type === "recipe") {
        recipe.push(part);
        unclear ||= conditionals > 0;
      } else {
        conditionals += part.type === "if" ? 1 : -1;
      }
    }
    for (const { name, anyName } of line.targets) {
      hasHiddenRules ||= anyName;
      const rule = rules.get(name);
      rules.set(name, {
        prerequisites: [...(rule?.prerequisites ?? []), ...line.prerequisites],
        recipe: [...(rule?.recipe ?? []), ...recipe],
        unclear:
          unclear || rule?.unclear === true || Boolean(rule?.recipe.length),
      });
    }
  }
  return { rules, hasHiddenRules };
}

/** What can come before a command's program, such as `PORT=1 poetry run`. */
const COMMAND_PREFIX_RE =
  /^(?:[({\s]|[A-Za-z_]\w*=\S*\s|\$[({](?!\w*(?:COMPOSE|DC))[^)}]*[)}]\s+(?:-m\s)?|(?:exec|env|sudo|time|npx|pnpx|bunx|uvx|bundle exec|(?:uv|poetry|pipenv|pdm|hatch|rye) run)\s+(?:-\S+\s+)*|(?:\S*\/)?python[\d.]*\s+-m\s)*/;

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
    rule.recipe.some(({ commands }) => {
      const here = !commands.some(({ text }) => /^\(?\s*cd\s/.test(text));
      return commands.some(
        ({ text, make }) =>
          SERVER_COMMAND_RE.test(text.replace(COMMAND_PREFIX_RE, "")) ||
          (here && make?.targets.some(starts)),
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

/** Whether a line only prints, and runs nothing to find out what. */
function onlyPrints({ commands, text }: MakefileRecipeLine): boolean {
  return (
    commands.length <= 1 &&
    commands.every(isEcho) &&
    !/`|\$\$|\$[({]shell\b/.test(text)
  );
}

function isEcho({ background, redirects, text }: MakefileCommand): boolean {
  return /^echo\b/.test(text) && !background && !redirects;
}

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
  const recipe = rule.recipe.filter((line) => !onlyPrints(line));
  let targets: string[] = [];
  if (recipe.length === 0) {
    // make would wait for the first server to end. One that goes to the
    // background doesn't need to run beside the others.
    const allStay = rule.prerequisites.every(
      (name) =>
        startsServer(makefile, name) &&
        !rules
          .get(name)
          ?.recipe.some(({ commands }) =>
            commands.some(({ background }) => background),
          ),
    );
    targets = allStay ? rule.prerequisites : [];
  } else if (recipe.length === 1 && rule.prerequisites.length === 0) {
    const [command, ...others] = recipe[0]?.commands ?? [];
    const make = others.length === 0 ? command?.make : undefined;
    targets =
      make && !command?.background && make.jobs >= make.targets.length
        ? make.targets
        : [];
  }
  if (
    targets.length < 2 ||
    !targets.every((name) => /^\w[\w.-]*$/.test(name) && rules.has(name))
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
