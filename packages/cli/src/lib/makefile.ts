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

/** One process of a target that runs several side by side. */
export type MakeProcess = {
  name: string;
  command: string;
  /** The process that must succeed before this one starts. */
  after?: string;
};

/** A name that needs no quotes, and so no option, path, or variable. */
const TARGET_RE = /^\w[\w.-]*$/;

/** The same, for a target that can also be a file, such as `web/node_modules`. */
const FILE_TARGET_RE = /^[\w.][\w./-]*$/;

/**
 * The processes that do the same as a target that runs others side by side:
 * with `$(MAKE) -j api web` as its only command, or with two or more servers
 * as prerequisites and no command. Each is its own `make <target>`.
 *
 * What the target needs first, and what two of the others both need, goes to
 * one process that runs before them, so it doesn't run twice at once.
 */
function sideBySide(
  makefile: Makefile,
  target: string,
): MakeProcess[] | undefined {
  const { rules, hasHiddenRules } = makefile;
  const rule = rules.get(target);
  if (!rule || rule.unclear || hasHiddenRules || rules.has(".NOTPARALLEL")) {
    return;
  }
  const recipe = rule.recipe.filter((line) => !onlyPrints(line));
  let targets: string[] = [];
  let first: string[] = [];
  if (recipe.length === 0) {
    // make would wait for the first server to end. One that goes to the
    // background doesn't need to run beside the others.
    const allStay = rule.prerequisites.every(
      (name) => startsServer(makefile, name) && !leavesBackground(rules, name),
    );
    targets = allStay ? rule.prerequisites : [];
  } else if (recipe.length === 1) {
    const [command, ...others] = recipe[0]?.commands ?? [];
    const make = others.length === 0 ? command?.make : undefined;
    if (make && !command?.background && make.jobs >= make.targets.length) {
      targets = make.targets;
      first = rule.prerequisites;
    }
  }
  if (
    targets.length < 2 ||
    new Set(targets).size < targets.length ||
    !targets.every((name) => TARGET_RE.test(name) && rules.has(name))
  ) {
    return;
  }
  const needs = targets.map((name) => buildSet(rules, name));
  const setup = findSetup(makefile, first, needs);
  if (!setup) {
    return;
  }
  if (setup.targets.length === 0) {
    return targets.map((name) => ({ name, command: `make ${name}` }));
  }
  const [only = "", ...more] = setup.targets;
  const after = more.length === 0 && TARGET_RE.test(only) ? only : "setup";
  if (targets.includes(after)) {
    return;
  }
  return [
    { name: after, command: `make ${setup.targets.join(" ")}` },
    ...targets.map((name, index) => {
      // `-o` keeps make from building it again.
      const built = [...(needs[index] ?? [])].filter(
        (need) => setup.builds.has(need) && rules.has(need),
      );
      const options = built.map((need) => `-o ${need} `).join("");
      return { name, command: `make ${options}${name}`, after };
    }),
  ];
}

/**
 * What to make before targets that run side by side: `first`, and what more
 * than one of them needs. Undefined when that can't be told, or when making it
 * on its own would change the result.
 *
 * @param needs - All that each target needs, with itself
 */
function findSetup(
  makefile: Makefile,
  first: readonly string[],
  needs: readonly (ReadonlySet<string> | undefined)[],
): { targets: string[]; builds: ReadonlySet<string> } | undefined {
  const { rules } = makefile;
  const counts = new Map<string, number>();
  for (const name of needs.flatMap((set) => [...(set ?? [])])) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // A file with no rule is never built, unless a pattern rule does.
  const hasPattern = [...rules.keys()].some((name) => name.includes("%"));
  const shared = [...counts.keys()].filter(
    (name) => (counts.get(name) ?? 0) > 1 && (hasPattern || rules.has(name)),
  );
  // Making one also makes what it needs.
  const within = (name: string) =>
    shared.some((other) => other !== name && buildSet(rules, other)?.has(name));
  const targets = [
    ...new Set([...first, ...shared.filter((name) => !within(name))]),
  ];
  const sets = targets.map((name) => buildSet(rules, name));
  const builds = new Set(sets.flatMap((set) => [...(set ?? [])]));
  const phony = new Set(rules.get(".PHONY")?.prerequisites);
  const clear =
    [...needs, ...sets].every(Boolean) &&
    shared.every((name) => builds.has(name)) &&
    [...builds].every(
      (name) => FILE_TARGET_RE.test(name) && !leavesBackground(rules, name),
    ) &&
    !targets.some((name) => startsServer(makefile, name)) &&
    // With `-o install`, a file that needs `install` would stay as it is.
    needs.every((set) =>
      [...(set ?? [])]
        .slice(1)
        .every(
          (name) =>
            builds.has(name) ||
            phony.has(name) ||
            !rules.get(name)?.prerequisites.some((need) => builds.has(need)),
        ),
    );
  return clear ? { targets, builds } : undefined;
}

/** Whether a target's own recipe leaves a command in the background. */
function leavesBackground(rules: Makefile["rules"], name: string): boolean {
  return (
    rules
      .get(name)
      ?.recipe.some(({ commands }) =>
        commands.some(({ background }) => background),
      ) === true
  );
}

/**
 * The target that starts the project, and the processes to run in its place,
 * if it runs several side by side. `dev` always counts; other names only when
 * they start a server, since `run` and `start` often do something else.
 */
export function findMakeTarget(
  source: string,
): { target: string; processes: MakeProcess[] | undefined } | undefined {
  const makefile = parseMakefile(source);
  const target = DEV_TARGETS.find(
    (name) =>
      makefile.rules.has(name) &&
      (name === "dev" || startsServer(makefile, name)),
  );
  return target
    ? { target, processes: sideBySide(makefile, target) }
    : undefined;
}
