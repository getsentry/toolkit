/**
 * v4 equivalents of sentry-cli v3 command lines.
 *
 * v4 rejects much of v3's syntax: subcommands after a plural alias
 * (`releases new 1.0`), `-o`/`-p` and other v3 short flags, flags that
 * became environment variables (`--auth-token`, `--url`), and flags v4
 * dropped (`sourcemaps upload --validate`). When v4 rejects such a line,
 * `application.ts` runs the v4 command built here from the user's
 * arguments, with a warning that v3 syntax is going away, or names it when
 * it can't be run as is. Nothing here runs a command.
 *
 * Mappings follow the migration guide
 * (`apps/cli-docs/src/content/docs/migrating-from-v3.md`).
 */

import { sentry } from "./app-identity.js";
import { getEnv } from "./env.js";
import { GLOBAL_FLAGS } from "./global-flags.js";
import { type CliRoutes, findRoutes } from "./route-registry.js";
import { shellQuote } from "./utils.js";

/** What to run in v4 instead of a v3 command line. */
export type V4Equivalent = {
  /**
   * Commands to run instead, each naming the program. More than one when
   * v4 needs one run per directory. Empty when v4 has no equivalent.
   */
  readonly commands: readonly string[];
  /** What changed that the commands don't show, such as a dropped flag. */
  readonly notes: readonly string[];
  /**
   * The commands to run instead, unless one needs something the user did
   * not pass, such as a deploy environment.
   */
  readonly run?: V4Run;
  /**
   * The command is a top-level v3 command that moved under a v4 group, such
   * as `upload-dif`. v4 has no route for it, so no argument error asks for
   * this equivalent; the caller looks it up before running.
   */
  readonly moved: boolean;
};

/** The v4 commands to run in place of a v3 one. */
export type V4Run = {
  /** Each command's arguments after the program name, run in order. */
  readonly argvs: readonly (readonly string[])[];
  /** Environment variables that replace v3 flags (`--auth-token`, `--url`). */
  readonly env: Readonly<Record<string, string>>;
  /** v3 `--allow-failure`: exit 0 whatever the command does. */
  readonly allowFailure: boolean;
};

/** Options of {@link findV4Equivalent}. */
export type V4EquivalentOptions = {
  /** Plural route aliases mapped to their singular route. */
  readonly pluralAliases: Readonly<Record<string, string>>;
  /**
   * The command got more positionals than it takes. Only then is a word
   * after a plural alias read as a subcommand of the singular route
   * (`projects view cli`); with a bad flag it is the list's target.
   */
  readonly extraPositional: boolean;
};

/** A user's word, quoted for a POSIX shell when it needs it. */
type Word = { readonly raw: string; readonly placeholder?: true };

/** A word to show as is: `<environment>`, `<token>`. */
function placeholder(text: string): Word {
  return { raw: text, placeholder: true };
}

/** Characters a shell word may hold unquoted. `~` stays quoted (`--url-prefix ~/`). */
const SAFE_WORD = /^[\w@%+=:,./^-]+$/;

function renderWord(word: Word): string {
  if (word.placeholder || SAFE_WORD.test(word.raw)) {
    return word.raw;
  }
  return shellQuote(word.raw);
}

/** A flag token split at its `=`: `--wait-for=60` → `--wait-for`, `60`. */
function splitFlag(token: string): { name: string; inline?: string } {
  const eq = token.indexOf("=");
  if (token.startsWith("--") && eq > 0) {
    return { name: token.slice(0, eq), inline: token.slice(eq + 1) };
  }
  return { name: token };
}

/** Index of `--`, after which every token is a positional. */
function escapeIndex(words: readonly string[]): number {
  const index = words.indexOf("--");
  return index === -1 ? words.length : index;
}

/**
 * Remove every `names` flag (and its value, if `takesValue`) from `words`,
 * and return the values in order (`""` for a boolean, or a missing value).
 */
function takeFlag(
  words: string[],
  names: readonly string[],
  takesValue: boolean,
): string[] {
  const values: string[] = [];
  let i = 0;
  while (i < escapeIndex(words)) {
    const { name, inline } = splitFlag(words[i] ?? "");
    if (!names.includes(name)) {
      i += 1;
      continue;
    }
    if (!takesValue || inline !== undefined) {
      words.splice(i, 1);
      values.push(inline ?? "");
      continue;
    }
    const [, value] = words.splice(i, 2);
    values.push(value ?? "");
  }
  return values;
}

/**
 * Flags that take a value, in v3 or v4, so that their values are not read
 * as positionals. `-n` is left out: v4's `--dry-run`, but v3's deploy name,
 * which {@link translateDeploys} takes first.
 */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  ...GLOBAL_FLAGS.filter((f) => f.kind === "value").map((f) => `--${f.name}`),
  "-o",
  "-p",
  "--auth-token",
  "--header",
  "--url",
  "-u",
  "-r",
  "-c",
  "--release",
  "--dist",
  "-d",
  "--url-prefix",
  "--ext",
  "-x",
  "--ignore",
  "-i",
  "--ignore-file",
  "-I",
  "--strip-prefix",
  "--url-suffix",
  "--note",
  "--bundle",
  "--bundle-sourcemap",
  "--wait-for",
  "--ref",
  "--released",
  "--started",
  "--finished",
  "--time",
  "-t",
  "--commit",
  "--path",
  "--from",
  "--initial-depth",
  "--env",
  "-e",
  "--name",
  "--environment",
  "--period",
  "--status",
  "--sort",
  "--limit",
  "--cursor",
  "--type",
  "--id",
]);

/** Index of the first positional of `words`, or -1. */
function firstPositional(words: readonly string[]): number {
  let i = 0;
  while (i < words.length) {
    const word = words[i] ?? "";
    if (word === "--") {
      return i + 1 < words.length ? i + 1 : -1;
    }
    if (!word.startsWith("-") || word === "-") {
      return i;
    }
    const { name, inline } = splitFlag(word);
    i += VALUE_FLAGS.has(name) && inline === undefined ? 2 : 1;
  }
  return -1;
}

/** Remove and return the first positional of `words`. */
function takePositional(words: string[]): string | undefined {
  const index = firstPositional(words);
  return index === -1 ? undefined : words.splice(index, 1)[0];
}

/**
 * A v3 flag of one command: renamed, dropped, or turned into a positional
 * by the command's translator.
 */
type FlagRule = {
  /** The v3 spellings, long and short. */
  readonly from: readonly string[];
  /** Whether it takes a value. */
  readonly value: boolean;
  /** The v4 flag; unset when v4 dropped it. */
  readonly to?: string;
  /** The variable v4 reads the value from instead, and what it holds. */
  readonly env?: { readonly name: string; readonly holds: string };
  /** The v4 flag takes its value only as `--flag=value`. */
  readonly inline?: true;
  /** Why it was dropped, or what replaces it. Defaults to "not in v4". */
  readonly note?: (args: readonly string[]) => string;
};

/** `a`, `a and b`, `a, b and c`. */
function joinAnd(items: readonly string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : (items[0] ?? "");
}

/** Flags translated by {@link applyFlagRules}. */
type FlagTranslation = {
  readonly notes: string[];
  readonly changed: boolean;
  /** Variables that take the place of v3 flags. */
  readonly env: Record<string, string>;
};

/**
 * Apply `rules` to `words`, appending renamed flags, and return notes that
 * name each renamed, dropped, or variable-backed flag.
 */
function applyFlagRules(
  words: string[],
  rules: readonly FlagRule[],
  positionals: () => readonly string[],
): FlagTranslation {
  const notes: string[] = [];
  const renames: string[] = [];
  const env: Record<string, string> = {};
  let changed = false;
  for (const rule of rules) {
    const values = takeFlag(words, rule.from, rule.value);
    if (values.length === 0) {
      continue;
    }
    changed = true;
    if (rule.env !== undefined) {
      env[rule.env.name] = values.at(-1) ?? "";
      notes.push(
        `v4 reads the ${rule.env.holds} from ${rule.env.name}, not ${rule.from[0]}.`,
      );
      continue;
    }
    if (rule.to === undefined) {
      notes.push(
        rule.note?.(positionals()) ?? `${rule.from[0]} is not in v4; dropped.`,
      );
      continue;
    }
    renames.push(
      `${rule.from[0]} as ${rule.inline ? `${rule.to}=<value>` : rule.to}`,
    );
    for (const value of values) {
      if (!rule.value) {
        words.push(rule.to);
      } else if (rule.inline) {
        words.push(`${rule.to}=${value}`);
      } else {
        words.push(rule.to, value);
      }
    }
    if (rule.note) {
      notes.push(rule.note(positionals()));
    }
  }
  if (renames.length > 0) {
    notes.unshift(`v4 spells ${joinAnd(renames)}.`);
  }
  return { notes, changed, env };
}

/** The first positional (a directory), or a placeholder. */
function directoryOf(args: readonly string[]): string {
  return renderWord({ raw: args[0] ?? "<directory>" });
}

/** `sentry-cli sourcemaps upload` flags that v4 renamed or dropped. */
const SOURCEMAP_UPLOAD_RULES: readonly FlagRule[] = [
  { from: ["-u"], value: true, to: "--url-prefix" },
  { from: ["-d"], value: true, to: "--dist" },
  { from: ["-x"], value: true, to: "--ext" },
  { from: ["-i"], value: true, to: "--ignore" },
  { from: ["-I"], value: true, to: "--ignore-file" },
  { from: ["-r"], value: true, to: "--release" },
  { from: ["--wait-for"], value: true, to: "--wait", inline: true },
  {
    from: ["--validate"],
    value: false,
    note: (args) =>
      `--validate is not in v4. To check how each file's sourcemap resolves, run: ${sentry`sourcemap resolve ${directoryOf(args)}`}`,
  },
  {
    from: ["--rewrite"],
    value: false,
    note: () => "--rewrite is the default in v4; dropped.",
  },
  {
    from: ["--debug-id-reference"],
    value: false,
    note: () => "--debug-id-reference is automatic in v4; dropped.",
  },
  { from: ["--decompress"], value: false },
  { from: ["--no-sourcemap-reference"], value: false },
  { from: ["--no-dedupe"], value: false },
  { from: ["--strict", "-s"], value: false },
  { from: ["--url-suffix"], value: true },
  { from: ["--note"], value: true },
  { from: ["--bundle"], value: true },
  { from: ["--bundle-sourcemap"], value: true },
];

/** Why `sourcemap inject` drops v3's org, project and release flags. */
const INJECT_NEEDS_NO_TARGET = () =>
  "sourcemap inject reads no org, project or release; dropped. Pass them to sourcemap upload.";

/** `sentry-cli sourcemaps inject` flags that v4 renamed or dropped. */
const SOURCEMAP_INJECT_RULES: readonly FlagRule[] = [
  { from: ["-x"], value: true, to: "--ext" },
  { from: ["-i"], value: true, to: "--ignore" },
  { from: ["-I"], value: true, to: "--ignore-file" },
  { from: ["-o"], value: true, note: INJECT_NEEDS_NO_TARGET },
  { from: ["-p"], value: true, note: INJECT_NEEDS_NO_TARGET },
  { from: ["-r", "--release"], value: true, note: INJECT_NEEDS_NO_TARGET },
];

/** v3 `-o`, which v4 reads from `SENTRY_ORG` on every command. */
const ORG_RULE: FlagRule = {
  from: ["-o"],
  value: true,
  env: { name: "SENTRY_ORG", holds: "org" },
};

/** `sentry-cli debug-files upload` flags that v4 renamed or dropped. */
const DEBUG_FILES_UPLOAD_RULES: readonly FlagRule[] = [
  { from: ["--wait-for"], value: true, to: "--wait", inline: true },
  { from: ["--force-foreground"], value: false },
];

/**
 * v4 uploads that take `[<org>/<project>]` before their paths, by route
 * path (the hidden `proguard` and `dart-symbol-map` groups too), and the v3
 * flags each renamed or dropped besides `-o`/`-p`. `sourcemap upload` takes
 * the target too, through {@link translateSourcemapUpload}.
 */
const TARGET_UPLOADS: readonly {
  readonly path: readonly [string, ...string[]];
  readonly rules: readonly FlagRule[];
}[] = [
  { path: ["debug-file", "upload"], rules: DEBUG_FILES_UPLOAD_RULES },
  { path: ["debug-file", "proguard", "upload"], rules: [] },
  { path: ["debug-file", "dart-symbol-map", "upload"], rules: [] },
  { path: ["debug-files", "upload"], rules: DEBUG_FILES_UPLOAD_RULES },
  { path: ["debug-files", "proguard", "upload"], rules: [] },
  { path: ["debug-files", "dart-symbol-map", "upload"], rules: [] },
  { path: ["proguard", "upload"], rules: [] },
  { path: ["dart-symbol-map", "upload"], rules: [] },
  { path: ["build", "upload"], rules: [] },
  { path: ["snapshot", "upload"], rules: [] },
  { path: ["code-mapping", "upload"], rules: [] },
  { path: ["code-mappings", "upload"], rules: [] },
];

/** `sentry-cli releases set-commits` flags that v4 renamed or dropped. */
const SET_COMMITS_RULES: readonly FlagRule[] = [
  { from: ["-c"], value: true, to: "--commit" },
  {
    from: ["--ignore-missing"],
    value: false,
    note: () =>
      "--ignore-missing is the default in v4: when the previous release's commit is not in the local history, set-commits reads the last --initial-depth commits instead.",
  },
  { from: ["--ignore-empty"], value: false },
];

/** `sentry-cli releases deploys <version> new` flags that v4 renamed. */
const DEPLOY_RULES: readonly FlagRule[] = [
  { from: ["-u"], value: true, to: "--url" },
];

/** A translated command, before the program name and environment are added. */
type Translation = {
  /** Each v4 command: its route path and arguments. */
  readonly commands: readonly (readonly Word[])[];
  readonly notes: readonly string[];
  /** Whether it differs from what the user typed, past the plural alias. */
  readonly changed: boolean;
  /** Variables that take the place of v3 flags, such as `SENTRY_ORG`. */
  readonly env?: Readonly<Record<string, string>>;
};

function words(...raw: (string | Word | undefined)[]): Word[] {
  return raw
    .filter((w): w is string | Word => w !== undefined)
    .map((w) => (typeof w === "string" ? { raw: w } : w));
}

/** Prefix `version` with `org/`, as `<org/version>` positionals take it. */
function orgVersion(
  org: string | undefined,
  version: string | undefined,
): string | Word {
  if (version === undefined) {
    return placeholder(org ? `${org}/<version>` : "<version>");
  }
  return org ? `${org}/${version}` : version;
}

/** `sentry-cli releases files <version> upload-sourcemaps <path>...` */
function translateReleaseFiles(
  args: string[],
  org: string | undefined,
  projects: readonly string[],
): Translation {
  const version = takePositional(args);
  const action = takePositional(args);
  if (action !== "upload-sourcemaps") {
    return {
      commands: [],
      notes: [
        `v4 has no release files. It uploads sourcemaps with: ${sentry`sourcemap upload <directory> --release ${renderWord({ raw: version ?? "<version>" })}`}`,
      ],
      changed: true,
    };
  }
  const targetFlags = [
    ...(org ? ["-o", org] : []),
    ...projects.flatMap((p) => ["-p", p]),
  ];
  const upload = translateSourcemapCommand(
    "upload",
    [...args, "--release", version ?? "<version>", ...targetFlags],
    true,
  );
  return {
    ...upload,
    notes: [
      "v4 renamed release files upload-sourcemaps to sourcemap upload.",
      ...upload.notes,
    ],
  };
}

const DEPLOY_ACTIONS = new Set(["new", "list"]);

/** The v3 deploys action, before or after the version, and the version. */
function takeDeployAction(args: string[]): {
  action: string | undefined;
  version: string | undefined;
} {
  const first = takePositional(args);
  if (first !== undefined && DEPLOY_ACTIONS.has(first)) {
    return { action: first, version: takePositional(args) };
  }
  const index = firstPositional(args);
  const second = index === -1 ? undefined : args[index];
  if (second !== undefined && DEPLOY_ACTIONS.has(second)) {
    args.splice(index, 1);
    return { action: second, version: first };
  }
  return { action: undefined, version: first };
}

/**
 * `sentry-cli releases deploys <version> new|list`, either order, and
 * `sentry-cli deploys new|list --release <version>`. As in v3, the release
 * defaults to `SENTRY_RELEASE`.
 */
function translateDeploys(
  args: string[],
  org: string | undefined,
): Translation {
  const [environment] = takeFlag(args, ["-e", "--env"], true);
  const [name] = takeFlag(args, ["-n", "--name"], true);
  const release = takeFlag(args, ["-r", "--release"], true).at(-1);
  const { notes, changed: renamed } = applyFlagRules(
    args,
    DEPLOY_RULES,
    () => [],
  );
  const { action, version: positional } = takeDeployAction(args);
  const version =
    positional ?? release ?? (getEnv()["SENTRY_RELEASE"] || undefined);
  if (positional === undefined && release !== undefined) {
    notes.push("v4 takes the release as an argument, not as --release.");
  }
  if (action !== "new") {
    return {
      commands: [
        words("release", "deploys", orgVersion(org, version), ...args),
      ],
      notes: [],
      changed:
        action !== undefined ||
        org !== undefined ||
        environment !== undefined ||
        name !== undefined ||
        release !== undefined ||
        renamed,
    };
  }
  return {
    commands: [
      words(
        "release",
        "deploy",
        orgVersion(org, version),
        environment ?? placeholder("<environment>"),
        name,
        ...args,
      ),
    ],
    notes: ["v4 renamed release deploys new to release deploy.", ...notes],
    changed: true,
  };
}

/** v3 release subcommands whose v4 name differs. */
const RELEASE_RENAMES: Readonly<Record<string, string>> = {
  new: "create",
  info: "view",
};

/** v4 release subcommands that take no `<org/version>`. */
const RELEASE_WITHOUT_VERSION = new Set(["list", "ls", "propose-version"]);

/**
 * `sentry-cli releases …`, and `sentry release …` with v3 flags. `-o`/`-p`
 * apply to every v3 release subcommand; v4 takes the org in the
 * `<org/version>` positional and projects only on `create` and `list`.
 */
function translateRelease(
  rest: readonly string[],
  fromPlural: boolean,
): Translation {
  const args = [...rest];
  const orgs = takeFlag(args, ["-o", "--org"], true);
  const projects = takeFlag(args, ["-p", "--project"], true).flatMap((p) =>
    p.split(","),
  );
  const org = orgs.at(-1);
  const targetFlags = orgs.length + projects.length > 0;
  const sub = takePositional(args) ?? "list";

  if (sub === "files") {
    return translateReleaseFiles(args, org, projects);
  }
  const orgNote = org
    ? ["v4 takes the org as <org>/<version>, not as a flag."]
    : [];
  if (sub === "deploys") {
    const deploys = translateDeploys(args, org);
    return {
      ...deploys,
      notes: [...orgNote, ...deploys.notes],
      changed: fromPlural || targetFlags || deploys.changed,
    };
  }
  if (sub === "list" || sub === "ls") {
    const project = projects[0] ?? "";
    const target = org ? `${org}/${project}` : project || undefined;
    return {
      commands: [words("release", "list", target, ...args)],
      notes: targetFlags
        ? ["v4 takes the org and project as <org>/<project>, not as flags."]
        : [],
      changed: targetFlags,
    };
  }

  const v4Sub = RELEASE_RENAMES[sub] ?? sub;
  const { notes, changed } =
    v4Sub === "set-commits"
      ? applyFlagRules(args, SET_COMMITS_RULES, () => [])
      : { notes: [], changed: false };
  const version = RELEASE_WITHOUT_VERSION.has(v4Sub)
    ? undefined
    : orgVersion(org, takePositional(args));
  const projectFlags =
    v4Sub === "create" ? projects.flatMap((p) => ["-p", p]) : [];
  return {
    commands: [words("release", v4Sub, version, ...projectFlags, ...args)],
    notes: [
      ...(v4Sub === sub
        ? []
        : [`v4 renamed release ${sub} to release ${v4Sub}.`]),
      ...(version === undefined ? [] : orgNote),
      ...notes,
    ],
    changed: fromPlural || targetFlags || changed || v4Sub !== sub,
  };
}

/**
 * `sentry-cli sourcemaps upload|inject <path>...`: v4 takes one directory per
 * run, so each path gets its own command.
 */
function translateSourcemapCommand(
  sub: "upload" | "inject",
  rest: readonly string[],
  changedBefore: boolean,
): Translation {
  const args = [...rest];
  // inject reads no target: SOURCEMAP_INJECT_RULES drops its -o/-p
  const target: ReturnType<typeof takeTarget> =
    sub === "upload"
      ? takeTarget(args)
      : { notes: [], changed: false, env: {} };
  const positionals = () => {
    const index = firstPositional(args);
    return index === -1 ? [] : [args[index] ?? ""];
  };
  const flagRules = applyFlagRules(
    args,
    sub === "upload" ? SOURCEMAP_UPLOAD_RULES : SOURCEMAP_INJECT_RULES,
    positionals,
  );
  const paths: string[] = [];
  for (let path = takePositional(args); path !== undefined;) {
    paths.push(path);
    path = takePositional(args);
  }
  const notes = [...target.notes, ...flagRules.notes];
  if (paths.length > 1) {
    notes.push(
      `v4 ${sub === "upload" ? "uploads" : "injects"} one directory per run.`,
    );
  }
  const commands = (paths.length > 0 ? paths : [undefined]).map((path) =>
    words(
      "sourcemap",
      sub,
      target.target,
      path ?? placeholder("<directory>"),
      ...args,
    ),
  );
  return {
    commands,
    notes,
    changed:
      changedBefore || target.changed || flagRules.changed || paths.length > 1,
    env: { ...target.env, ...flagRules.env },
  };
}

/**
 * Take v3's `-o`/`-p` from an upload's arguments. `-p` (with `-o`, if
 * given) becomes the `[<org>/<project>]` first argument. `-o` alone stays
 * `SENTRY_ORG`, since an upload's target names a project.
 */
function takeTarget(args: string[]): {
  readonly target?: string;
  readonly notes: readonly string[];
  readonly changed: boolean;
  readonly env: Readonly<Record<string, string>>;
} {
  const org = takeFlag(args, ["-o"], true).at(-1);
  const project = takeFlag(args, ["-p"], true).at(-1);
  const changed = org !== undefined || project !== undefined;
  if (project) {
    return {
      target: org ? `${org}/${project}` : project,
      notes: [
        org
          ? "v4 takes the org and project as an <org>/<project> first argument, not as -o and -p."
          : "v4 takes the project as a <project> first argument, not as -p.",
      ],
      changed,
      env: {},
    };
  }
  return org === undefined
    ? { notes: [], changed, env: {} }
    : {
        notes: ["v4 reads the org from SENTRY_ORG, not -o."],
        changed,
        env: { SENTRY_ORG: org },
      };
}

/**
 * `sentry-cli debug-files upload` and the other {@link TARGET_UPLOADS}, with
 * v3's `-o`/`-p` as their target (see {@link takeTarget}).
 */
function translateTargetUpload(
  rest: readonly string[],
  upload: (typeof TARGET_UPLOADS)[number],
): Translation {
  const args = [...rest];
  const target = takeTarget(args);
  const [route, ...sub] = upload.path;
  for (const _ of sub) {
    takePositional(args);
  }
  const flagRules = applyFlagRules(args, upload.rules, () => []);
  return {
    commands: [words(route, ...sub, target.target, ...args)],
    notes: [...target.notes, ...flagRules.notes],
    changed: target.changed || flagRules.changed,
    env: target.env,
  };
}

/**
 * Translate the words after the command name, by v4 route.
 *
 * @param fromPlural - A plural alias stood for the route, and its first
 *   positional is a subcommand.
 * @param listAlias - A plural alias stood for the route's list command.
 */
function translateCommand(
  route: string,
  rest: readonly string[],
  fromPlural: boolean,
  listAlias: boolean,
): Translation {
  if (route === "release") {
    return translateRelease(rest, fromPlural);
  }
  const sub = rest[firstPositional(rest)];
  if (
    (route === "sourcemap" || route === "sourcemaps") &&
    (sub === "upload" || sub === "inject")
  ) {
    const args = [...rest];
    takePositional(args);
    const upload = translateSourcemapCommand(sub, args, false);
    return route === "sourcemaps"
      ? {
          ...upload,
          notes: ["v4 renamed sourcemaps to sourcemap.", ...upload.notes],
        }
      : upload;
  }
  const upload = TARGET_UPLOADS.find(
    ({ path: [first, ...sub] }) =>
      first === route && isPositionalPrefix(rest, sub),
  );
  if (upload) {
    const translation = translateTargetUpload(rest, upload);
    // A plural list alias stood for the group (`snapshots upload`)
    return { ...translation, changed: fromPlural || translation.changed };
  }
  const args = [...rest];
  const { notes, changed, env } = applyFlagRules(args, [ORG_RULE], () => []);
  return {
    commands: [
      words(route, listAlias && sub !== "list" ? "list" : undefined, ...args),
    ],
    notes,
    changed: fromPlural || changed,
    env,
  };
}

type RoutingTarget = ReturnType<CliRoutes["getRoutingTargetForInput"]>;

/** The registered command that `words` run, if any. */
function findCommand(words: readonly string[]) {
  let target: RoutingTarget = findRoutes();
  for (const word of words) {
    if (!target || !("getRoutingTargetForInput" in target)) {
      break;
    }
    const next = target.getRoutingTargetForInput(word);
    if (!next) {
      break;
    }
    target = next;
  }
  return target && "getRoutingTargetForInput" in target
    ? target.getDefaultCommand()
    : target;
}

/**
 * v4 commands with a `--url` of their own, such as a release's URL or
 * `auth login --url`. Elsewhere, v3's `--url` is the Sentry server.
 */
function takesOwnUrl(command: readonly Word[]): boolean {
  return findCommand(command.map((w) => w.raw))?.usesFlag("url") ?? false;
}

/** Whether `word` is a subcommand of the top-level `route`. */
function isSubcommand(route: string, word: string): boolean {
  const target = findRoutes()?.getRoutingTargetForInput(route);
  return (
    target !== undefined &&
    "getRoutingTargetForInput" in target &&
    target.getRoutingTargetForInput(word) !== undefined
  );
}

/** Whether the first positionals of `words` are `prefix`. */
function isPositionalPrefix(
  words: readonly string[],
  prefix: readonly string[],
): boolean {
  const rest = [...words];
  return prefix.every((word) => takePositional(rest) === word);
}

/** How many positionals `words` holds. */
function positionalCount(words: readonly string[]): number {
  const rest = [...words];
  let count = 0;
  while (takePositional(rest) !== undefined) {
    count += 1;
  }
  return count;
}

/** Global flags v4 accepts before the command, by token. */
function globalFlagKinds(): Map<string, "boolean" | "value"> {
  const kinds = new Map<string, "boolean" | "value">();
  for (const flag of GLOBAL_FLAGS) {
    kinds.set(`--${flag.name}`, flag.kind);
    if (flag.short) {
      kinds.set(`-${flag.short}`, flag.kind);
    }
    if (flag.kind === "boolean") {
      kinds.set(`--no-${flag.name}`, "boolean");
    }
  }
  return kinds;
}

/** Whether `word` names a top-level route of the registered route map. */
function isRouteName(word: string): boolean {
  return (
    findRoutes()
      ?.getAllEntries()
      .some(
        (entry) => entry.name.original === word || entry.aliases.includes(word),
      ) ?? false
  );
}

/**
 * Top-level v3 commands that moved under a v4 group, and the words v4 runs in
 * their place. `difutil` maps only the subcommands `debug-file` has;
 * `deploys` goes through the release translator, which moves `--release`
 * and `-e` into the positionals.
 */
const MOVED_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  login: ["auth", "login"],
  logout: ["auth", "logout"],
  update: ["cli", "upgrade"],
  uninstall: ["cli", "uninstall"],
  "upload-dif": ["debug-file", "upload"],
  "upload-dsym": ["debug-file", "upload"],
  "upload-proguard": ["debug-file", "proguard", "upload"],
  difutil: ["debug-file"],
  deploys: ["release", "deploys"],
};

/**
 * The v4 route and the words after it for a moved v3 command, or `undefined`
 * when `name` isn't one.
 */
function movedCommand(
  name: string,
  after: readonly string[],
): { route: string; after: string[] } | undefined {
  const moved = Object.hasOwn(MOVED_COMMANDS, name)
    ? MOVED_COMMANDS[name]
    : undefined;
  if (!moved || isRouteName(name)) {
    return;
  }
  const [route = "", ...words] = moved;
  if (name === "difutil") {
    const sub = after[firstPositional(after)];
    if (sub === undefined || !isSubcommand(route, sub)) {
      return;
    }
  }
  return { route, after: [...words, ...after] };
}

/** The flags before the command name, sorted by what v4 does with them. */
type Leading = {
  /** v4 global flags, kept before the command. */
  readonly globals: string[];
  /** Command flags v3 took before the command; v4 reads them after it. */
  readonly misplaced: string[];
  /** v3 `--url` before the command: the Sentry server. */
  readonly url: string | undefined;
  /** Index of the command name. */
  readonly commandIndex: number;
};

function readLeading(args: readonly string[]): Leading {
  const kinds = globalFlagKinds();
  const globals: string[] = [];
  const misplaced: string[] = [];
  let url: string | undefined;
  let i = 0;
  while (i < args.length) {
    const word = args[i] ?? "";
    if (!word.startsWith("-") || word === "--") {
      break;
    }
    const { name, inline } = splitFlag(word);
    const next = args[i + 1];
    const kind = kinds.get(name);
    const takesValue =
      inline === undefined &&
      (name === "--url" ||
        kind === "value" ||
        (kind === undefined &&
          next !== undefined &&
          (VALUE_FLAGS.has(name) ||
            (!next.startsWith("-") && !isRouteName(next)))));
    const value = inline ?? (takesValue ? next : undefined);
    const tokens = takesValue && next !== undefined ? [word, next] : [word];
    if (name === "--url") {
      url = value;
    } else if (kind) {
      globals.push(...tokens);
    } else {
      misplaced.push(...tokens);
    }
    i += tokens.length;
  }
  return { globals, misplaced, url, commandIndex: i };
}

/**
 * The v4 command line for a v3 one, or `undefined` when `args` has nothing
 * v3-specific that v4 spells differently.
 *
 * @param args - The arguments after the program name
 */
export function findV4Equivalent(
  args: readonly string[],
  options: V4EquivalentOptions,
): V4Equivalent | undefined {
  const all = [...args];
  const env: Word[] = [];
  const runEnv: Record<string, string> = {};
  const notes: string[] = [];
  let changed = false;
  let allowFailure = false;

  const tokens = takeFlag(all, ["--auth-token"], true);
  const token = tokens.at(-1);
  if (token !== undefined) {
    // v3's flag beat a stored login; the variable alone does not
    runEnv["SENTRY_AUTH_TOKEN"] = token;
    runEnv["SENTRY_FORCE_ENV_TOKEN"] = "1";
    env.push(placeholder("SENTRY_AUTH_TOKEN=<token>"));
    notes.push(
      "v4 has no --auth-token flag; it reads the token from SENTRY_AUTH_TOKEN.",
    );
  }
  const headers = takeFlag(all, ["--header"], true);
  if (headers.length > 0) {
    runEnv["SENTRY_CUSTOM_HEADERS"] = headers.join("; ");
    env.push(placeholder("SENTRY_CUSTOM_HEADERS='<name>: <value>'"));
    notes.push(
      "v4 has no --header flag; it reads custom headers from SENTRY_CUSTOM_HEADERS.",
    );
  }
  if (takeFlag(all, ["--quiet", "--silent"], false).length > 0) {
    changed = true;
    notes.push(
      "v4 has no --quiet; pipe the output, or pass --log-level error.",
    );
  }
  if (takeFlag(all, ["--allow-failure"], false).length > 0) {
    allowFailure = true;
    notes.push("v4 has no --allow-failure; `|| true` ignores a failure.");
  }

  const leading = readLeading(all);
  // `-V` before the command prints the version, as in v3; the command after
  // it never runs, so it has no v4 equivalent to run either
  if (leading.misplaced.includes("-V")) {
    return;
  }
  const commandName = all[leading.commandIndex];
  if (commandName === undefined) {
    return;
  }
  const urlNote = "v4 reads the Sentry URL from SENTRY_URL, not --url.";
  let movedUrl = leading.url !== undefined;
  if (leading.url !== undefined) {
    // SENTRY_HOST wins over SENTRY_URL; v3's --url won over both
    runEnv["SENTRY_HOST"] = leading.url;
    runEnv["SENTRY_URL"] = leading.url;
    env.push({ raw: `SENTRY_URL=${leading.url}` });
    notes.push(urlNote);
  }
  if (leading.misplaced.length > 0) {
    changed = true;
    notes.push("v4 reads command flags only after the command.");
  }

  const moved = movedCommand(commandName, all.slice(leading.commandIndex + 1));
  if (moved) {
    changed = true;
  }
  const singular = moved ? undefined : options.pluralAliases[commandName];
  const route = moved?.route ?? singular ?? commandName;
  // The command flags v3 took before the command go through the same
  // translation as the ones after it, ahead of any `--`.
  const after = moved?.after ?? all.slice(leading.commandIndex + 1);
  const escape = after.includes("--") ? after.indexOf("--") : after.length;
  const rest = [
    ...after.slice(0, escape),
    ...leading.misplaced,
    ...after.slice(escape),
  ];
  // Past `releases`, the release translator knows v3's subcommands. Past
  // another plural alias, a word is a subcommand only when the list command
  // got more positionals than it takes. A bad flag fails first, so count
  // them here too (`projects --auth-token T view cli`).
  const sub = rest[firstPositional(rest)];
  const fromPlural =
    singular !== undefined &&
    (options.extraPositional ||
      route === "release" ||
      (sub !== undefined &&
        positionalCount(rest) > 1 &&
        isSubcommand(route, sub)));
  const listAlias = singular !== undefined && !fromPlural;
  const translation = translateCommand(route, rest, fromPlural, listAlias);
  if (singular !== undefined) {
    notes.push(
      `v4 renamed ${commandName} to ${listAlias && sub !== "list" ? `${route} list` : route}.`,
    );
  }
  notes.push(...translation.notes);
  for (const [name, value] of Object.entries(translation.env ?? {})) {
    runEnv[name] = value;
    env.push({ raw: `${name}=${value}` });
  }

  const lines = translation.commands.map((command) => {
    const tail = [...command];
    const urls = takesOwnUrl(command) ? [] : takeWordFlag(tail, "--url");
    const url = urls.at(-1);
    if (url !== undefined) {
      movedUrl = true;
      runEnv["SENTRY_HOST"] = url;
      runEnv["SENTRY_URL"] = url;
      notes.push(urlNote);
    }
    const prefix = [
      ...env,
      ...urls.map((u) => ({ raw: `SENTRY_URL=${u}` })),
    ].map(renderWord);
    const words: Word[] = [...leading.globals.map((raw) => ({ raw })), ...tail];
    const line = words.map(renderWord).join(" ");
    const commandLine = sentry`${line}`;
    const full =
      prefix.length > 0 ? `${prefix.join(" ")} ${commandLine}` : commandLine;
    return {
      text: allowFailure ? `${full} || true` : full,
      words,
    };
  });
  const commands = lines.map((l) => l.text);

  if (
    !(changed || translation.changed || env.length > 0 || allowFailure) &&
    !movedUrl
  ) {
    return;
  }
  const runnable =
    lines.length > 0 &&
    lines.every((line) => !line.words.some((w) => w.placeholder));
  return {
    commands,
    notes: [...new Set(notes)],
    moved: moved !== undefined,
    ...(runnable && {
      run: {
        argvs: lines.map((line) => line.words.map((w) => w.raw)),
        env: runEnv,
        allowFailure,
      },
    }),
  };
}

/** Remove `name` and its value from `command`'s words, returning the values. */
function takeWordFlag(command: Word[], name: string): string[] {
  const values: string[] = [];
  let i = 0;
  while (i < command.length) {
    const word = command[i];
    const { name: flag, inline } = splitFlag(word?.raw ?? "");
    if (word?.raw === "--") {
      break;
    }
    if (word?.placeholder || flag !== name) {
      i += 1;
      continue;
    }
    const [, value] = command.splice(i, inline === undefined ? 2 : 1);
    values.push(inline ?? value?.raw ?? "");
  }
  return values;
}
