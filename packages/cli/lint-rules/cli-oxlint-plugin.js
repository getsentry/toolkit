import { readFileSync } from "node:fs";
import { marked } from "marked";

const name = "sentry-cli";

function member(node, property) {
  return (
    node?.type === "MemberExpression" &&
    !node.computed &&
    node.property.name === property
  );
}

function call(node, property) {
  return node.type === "CallExpression" && member(node.callee, property);
}

/** `packages` lists the workspace directories a rule may run in. */
function rule(message, visitors, schema = [], packages = ["/packages/cli/"]) {
  return {
    meta: { type: "problem", docs: { description: message }, schema },
    create(context) {
      const filename = context.filename.replaceAll("\\", "/");
      if (!packages.some((dir) => filename.includes(dir))) return {};
      return visitors(context, filename, (node, override = message) =>
        context.report({ node, message: override }),
      );
    },
  };
}

function someNode(node, predicate) {
  if (!node || typeof node !== "object") return false;
  if (predicate(node)) return true;
  return Object.entries(node).some(
    ([key, value]) =>
      key !== "parent" &&
      (Array.isArray(value)
        ? value.some((child) => someNode(child, predicate))
        : value && typeof value === "object" && someNode(value, predicate)),
  );
}

function containsIdentifier(node, identifier) {
  return someNode(
    node,
    (n) => n.type === "Identifier" && n.name === identifier,
  );
}

function readsProperty(node, object, property) {
  return someNode(
    node,
    (n) =>
      member(n, property) &&
      n.object.type === "Identifier" &&
      n.object.name === object,
  );
}

const FUNCTION_TYPES = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

/**
 * Top-level functions of a module by name: `function f() {}` and
 * `const f = () => {}`, exported or not.
 */
function moduleFunctions(program) {
  const functions = new Map();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      functions.set(declaration.id.name, declaration);
    }
    if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (
          declarator.id.type === "Identifier" &&
          FUNCTION_TYPES.has(declarator.init?.type)
        )
          functions.set(declarator.id.name, declarator.init);
      }
    }
  }
  return functions;
}

/** Whether a function reads its second parameter (the parsed `--fields`). */
function readsFieldsParameter(fn) {
  const fields = fn.params[1];
  const name =
    fields?.type === "AssignmentPattern" ? fields.left?.name : fields?.name;
  return Boolean(name) && containsIdentifier(fn.body, name);
}

/** `jsonTransform: ...` properties anywhere under a node. */
function jsonTransformProperties(node) {
  const found = [];
  someNode(node, (n) => {
    if (
      n.type === "Property" &&
      (n.key?.name ?? n.key?.value) === "jsonTransform"
    )
      found.push(n);
    return false;
  });
  return found;
}

/**
 * Target positional types from `src/lib/target-positional.ts`, and
 * `boundArguments` positionals (`BoundArguments` and the commands' aliases).
 */
const BOUND_TARGET_TYPES = new Set([
  "ListCommandTarget",
  "OrgOptionalTarget",
  "OrgProjectTarget",
  "OrgTarget",
  "ProjectBoundTarget",
  "ReleaseTarget",
  "AlertRuleArgument",
  "AttributeViewArguments",
  "BoundArguments",
  "ConversationArguments",
  "DashboardArguments",
  "DashboardCreateArguments",
  "DashboardListArguments",
  "EventViewArguments",
  "IntegrationArguments",
  "IssuesArguments",
  "LogListArguments",
  "LogViewArguments",
  "ProjectCreateArguments",
  "ReplayArguments",
  "SpanListArguments",
  "SpanViewArguments",
  "TeamCreateTarget",
  "TokenArguments",
  "TokenCreateTarget",
  "TraceLogsArguments",
  "TraceViewArguments",
  "TrialStartArguments",
  "UploadArguments",
  "WidgetAddArguments",
]);

function boundTargetParams(fn) {
  return fn.params.filter((param) => {
    const type = param.typeAnnotation?.typeAnnotation;
    return (
      param.type === "Identifier" &&
      type?.type === "TSTypeReference" &&
      BOUND_TARGET_TYPES.has(type.typeName.name)
    );
  });
}

function silentBody(block, parameter) {
  if (block?.type !== "BlockStatement" || block.body.length > 1) return false;
  if (block.body.length === 0) return true;
  const statement = block.body[0];
  return (
    statement.type === "ReturnStatement" &&
    (parameter?.type !== "Identifier" ||
      !containsIdentifier(statement.argument, parameter.name))
  );
}

/** Static text of a string expression; dynamic parts become line breaks. */
function staticText(node) {
  if (node?.type === "Literal") {
    return typeof node.value === "string" ? node.value : "";
  }
  if (node?.type === "TemplateLiteral") {
    return node.quasis.map((quasi) => quasi.value.cooked ?? "").join("\n");
  }
  if (node?.type === "BinaryExpression" && node.operator === "+") {
    return staticText(node.left) + staticText(node.right);
  }
  if (node?.type === "ConditionalExpression") {
    return `${staticText(node.consequent)}\n${staticText(node.alternate)}`;
  }
  if (
    node?.type === "TSAsExpression" ||
    node?.type === "TSSatisfiesExpression"
  ) {
    return staticText(node.expression);
  }
  return "";
}

/** Matches a heading or label line that opens an Examples section. */
const EXAMPLES_LABEL_RE = /^examples?:?$/i;

/** Matches an indented `sentry …` usage line, whatever label sits above it. */
const EXAMPLE_LINE_RE = /^[ \t]+sentry\s/;

/** Whether help text has an Examples section or free-text example lines. */
function hasExamplesSection(text) {
  if (text.split("\n").some((line) => EXAMPLE_LINE_RE.test(line))) {
    return true;
  }
  return marked
    .lexer(text)
    .some((token) =>
      token.type === "heading"
        ? EXAMPLES_LABEL_RE.test(token.text.trim())
        : token.type === "paragraph" &&
          token.text
            .split("\n")
            .some((line) => EXAMPLES_LABEL_RE.test(line.trim())),
    );
}

/**
 * Most words a `fullDescription` may have. `--help` prints it above the flags,
 * and half of the commands need fewer than 45.
 */
const MAX_DESCRIPTION_WORDS = 200;

/**
 * Command files with a longer `fullDescription`, as paths under
 * `packages/cli/src/commands/`. The list is frozen and only shrinks
 * (`test/lib/lint-rules/frozen-exceptions.test.ts`).
 */
export const LONG_DESCRIPTION_EXCEPTIONS = new Set([
  "dashboard/widget/index.ts",
  "debug-file/upload.ts",
  "event/send.ts",
  "event/view.ts",
  "local/run.ts",
  "monitor/run.ts",
  "release/set-commits.ts",
  "sourcemap/upload.ts",
  "wizard.ts",
]);

/** Regex sources that match markdown headings or code fences. */
const MARKDOWN_STRUCTURE_RE = /(?:(?<!\[)\^|\\n)\(?(?:\?:)?#|`\{3|```|~\{3|~~~/;

/** Source of a regex literal or a `new RegExp("...")` with a static pattern. */
function regexSource(node) {
  if (node.type === "Literal" && node.regex) return node.regex.pattern;
  if (
    node.type === "NewExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "RegExp"
  )
    return staticText(node.arguments[0]);
  return "";
}

/**
 * Helpers that parse ID positionals by hand. Commands parse IDs with
 * `parseIdArguments()` (src/lib/id-arguments.ts), so every command takes
 * the same forms; issues take `issuePositional` or `issuesPositional`
 * (src/commands/issue/positional.ts).
 */
const AD_HOC_ID_PARSING = new Set([
  "parseSlashSeparatedArg",
  "detectSwappedViewArgs",
  "HEX_ID_RE",
  "SPAN_ID_RE",
  // `[<org>/]<name>` split on an org-slug regex: names of org-only kinds
  // (`ID_KINDS.release`, `token`, ...) go through `parseOrgNameInput()` or
  // `parseIdArguments()`
  "parseOrgScopedArg",
  "ORG_SLUG_RE",
  "parseReleaseArg",
  // Alert rules split on slashes: `ID_KINDS.issueAlertRule` and
  // `metricAlertRule` read `[<org>/]<project>/<rule>` and `<org>/<rule>`
  "parseIssueRuleArg",
  "parseMetricRuleArg",
]);

/**
 * Helpers that leave a target positional for `func` to parse:
 * `withCompletionTarget` tags a parser that can leave the value raw, and the
 * others parse a raw string (applying a pasted URL's server as they go).
 * Commands take targets as bound positionals instead
 * (src/lib/target-positional.ts, `boundArguments`), which parse before the
 * command runs, carry the completion kind, and resolve on `target.resolved`.
 */
const UNBOUND_TARGET_PARSING = new Set([
  "withCompletionTarget",
  "parseOrgProjectArg",
  "resolveOrgOnlyFromArg",
  "resolveOrgOptionalFromArg",
  "resolveProjectBoundFromArg",
]);

/** Whether `node` uses one of `names`; imports and `typeof` do not. */
function usesName(node, names) {
  return (
    names.has(node.name) &&
    node.parent?.type !== "ImportSpecifier" &&
    node.parent?.type !== "TSTypeQuery"
  );
}

/** Visitors reporting each use of one of `names` in a command file. */
function bannedNames(file, names, report, message) {
  if (!file.includes("/src/commands/")) return {};
  return {
    Identifier(node) {
      if (usesName(node, names)) report(node, message);
    },
  };
}

const ID_ARGUMENT_PARSERS = new Set(["parseIdArguments", "parseIdArgument"]);

/** Whether `node` is `ID_KINDS.<kind>`. */
function isIdKind(node) {
  return (
    node?.type === "MemberExpression" &&
    node.object.type === "Identifier" &&
    node.object.name === "ID_KINDS"
  );
}

/**
 * Parameters exempt from shell completion coverage, shared with
 * test/lib/completion-coverage.test.ts.
 */
const COMPLETION_EXEMPTIONS = JSON.parse(
  readFileSync(
    new URL("./completion-exemptions.json", import.meta.url),
    "utf8",
  ),
).exemptions;

/** Built-in conversions, which carry no completion kind. */
const BUILTIN_PARSERS = new Set([
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Date",
  "parseInt",
  "parseFloat",
]);

/** Objects whose static parsers (`JSON.parse`, `Number.parseInt`) are built-ins. */
const BUILTIN_PARSER_OBJECTS = new Set(["JSON", "Number", "Date", "BigInt"]);

/** The non-computed property `key` of an object literal. */
function objectProperty(node, key) {
  return node.properties.find(
    (p) =>
      p.type === "Property" &&
      !p.computed &&
      (p.key.name ?? p.key.value) === key,
  );
}

/**
 * The parameter an object literal defines, as the coverage test names it:
 * `--name` for a flag, keyed by its name (flags can have a `placeholder`
 * too), and `<placeholder>` for a positional, which sits in a tuple's
 * `parameters` array or an array positional's `parameter`.
 */
function parameterName(node) {
  const parent = node.parent;
  if (
    parent?.type === "Property" &&
    parent.value === node &&
    !parent.computed
  ) {
    const key = parent.key.name ?? parent.key.value;
    if (key !== "parameter") return `--${key}`;
  }
  const placeholder = objectProperty(node, "placeholder")?.value;
  if (placeholder?.type === "Literal" && typeof placeholder.value === "string")
    return `<${placeholder.value}>`;
  return undefined;
}

/**
 * Whether an object literal defines a flag, such as `{ kind: "boolean" }` or
 * `{ kind: "boolean" as const }`.
 */
function isFlagDefinition(node) {
  return staticText(objectProperty(node, "kind")?.value) !== "";
}

/** Why a `parse` value declares no completion kind, or `undefined`. */
function untaggedParser(value) {
  if (value.type === "Identifier" && BUILTIN_PARSERS.has(value.name))
    return `\`${value.name}\` has no completion kind. Use parseText, textParser(${value.name}), or another tagged parser from src/lib/completion-target.ts.`;
  if (
    value.type === "MemberExpression" &&
    value.object.type === "Identifier" &&
    BUILTIN_PARSER_OBJECTS.has(value.object.name)
  )
    return `\`${value.object.name}.${value.property.name}\` has no completion kind. Wrap it in textParser() or choiceParser().`;
  if (
    value.type === "ArrowFunctionExpression" ||
    value.type === "FunctionExpression"
  )
    return "An inline parser has no completion kind. Wrap it in textParser(), choiceParser(), or choiceListParser(), or use a bound parser.";
  return undefined;
}

/**
 * Top-level routes of the CLI, read from `src/command-manifest.ts` (one
 * `name: group(…)`, `name: command(…)`, or `name: hidden(…)` entry each). Only `sentry <route>`
 * is a command; `sentry binary` or `sentry v1.2` is prose.
 */
const ROUTE_NAMES = new Set(
  [
    ...readFileSync(
      new URL("../src/command-manifest.ts", import.meta.url),
      "utf-8",
    ).matchAll(/^ {2}"?([a-z][a-z0-9-]*)"?: (?:group|command|hidden)\(/gm),
  ].map(([, routeName]) => routeName),
);

/** Stands in for an interpolation, which may be any word. */
const INTERPOLATION = "\uFFFC";

/**
 * `sentry` and the word after it: a route, a flag, a `<placeholder>`, or an
 * interpolation.
 */
const SENTRY_WORD_RE =
  /(?:^|[\s`'"(])sentry (\uFFFC|<|--?[a-z]|[a-z][a-z0-9-]*)/g;

/** Whether `text` names a `sentry <command>`. */
function namesSentryCommand(text) {
  for (const [, word] of text.matchAll(SENTRY_WORD_RE)) {
    if (
      word === INTERPOLATION ||
      word === "<" ||
      word.startsWith("-") ||
      ROUTE_NAMES.has(word)
    )
      return true;
  }
  return false;
}

/** The tag that builds a command hint: `` sentry`issue list` ``. */
function isSentryTag(node) {
  return (
    node.type === "TaggedTemplateExpression" &&
    node.tag.type === "Identifier" &&
    node.tag.name === "sentry"
  );
}

/** Text of a template literal, each interpolation as one word. */
function templateText(node) {
  return node.quasis
    .map((quasi) => quasi.value.cooked ?? "")
    .join(INTERPOLATION);
}

/** Properties whose text is command help, written for the `sentry` binary. */
const HELP_TEXT_KEYS = new Set([
  "docs",
  "fullDescription",
  "brief",
  "examples",
]);

/** Key of a property node, as written. */
function propertyKey(node) {
  return node.key?.name ?? node.key?.value;
}

/**
 * Whether `node` is a step of a `docs.examples` entry: the `run` value, an
 * element of a `run` array, or the `args` of a `{ prefix, args }` step.
 */
function isExampleStep(node) {
  let current = node.parent;
  if (current?.type === "Property" && propertyKey(current) === "args") {
    current = current.parent?.parent;
  }
  if (current?.type === "ArrayExpression") current = current.parent;
  return current?.type === "Property" && propertyKey(current) === "run";
}

/** Whether `node` sits inside a function body. */
function hasFunctionAncestor(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (FUNCTION_TYPES.has(current.type)) return true;
  }
  return false;
}

/** Whether `node` sits in a command hint helper or in command help text. */
function isInvocationSafe(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (FUNCTION_TYPES.has(current.type)) return false;
    if (isSentryTag(current)) return true;
    if (
      current.type === "Property" &&
      HELP_TEXT_KEYS.has(current.key?.name ?? current.key?.value)
    )
      return true;
    if (
      current.type === "VariableDeclarator" &&
      HELP_TEXT_KEYS.has(current.id?.name)
    )
      return true;
  }
  return false;
}

/**
 * Sanctioned raw API transports for `sentry-cli/no-manual-api-request`, keyed by
 * a path under `packages/cli/src/`. `true` exempts the whole file, for the
 * transport itself and for hosts that aren't the Sentry API. A list names the
 * top-level functions allowed to call the helpers. Each entry needs a reason.
 *
 * The function lists are frozen and only shrink
 * (`test/lib/lint-rules/manual-api-request-exceptions.test.ts`). A Sentry API route
 * with no generated operation gets published in getsentry/sentry, then called
 * through the `@sentry/api` operation that follows.
 */
export const MANUAL_API_REQUEST_EXCEPTIONS = new Map([
  // Defines apiRequest, apiRequestToRegion and apiRequestToRegionNoContent.
  ["lib/api/infrastructure.ts", true],
  // Re-exports the infrastructure helpers.
  ["lib/api-client.ts", true],
  // Defines customFetch.
  ["lib/custom-ca.ts", true],
  // `/auth/`: private fallback for servers that predate the public `/users/me/` read.
  ["lib/api/users.ts", ["getCurrentUser"]],
  // `projects/?query=dsn:`: fallback for servers without the DSN-keyed project lookup.
  ["lib/api/projects.ts", ["findProjectByDsnKeyOnOldServer"]],
  // `replay list --json` prints `info_ids`/`warning_ids`, which the generated field enum omits.
  ["lib/api/replays.ts", ["fetchReplayPage"]],
  // getsentry billing (`/customers/{org}/`, `/product-trial/`) stays private.
  ["lib/api/trials.ts", ["getCustomerTrialInfo", "startProductTrial"]],
  [
    "lib/api/preprod-artifacts.ts",
    [
      // Signed storage URLs, not API routes: the token only goes to the region origin.
      "downloadBuildArtifact",
      // `snapshots/upload-options/` is private upload transport config.
      "fetchSnapshotsUploadOptions",
      // Archive `?download` streams a ZIP and is excluded from the spec.
      "openSnapshotArchive",
    ],
  ],
  // Unauthenticated transport for the generated shared-issue call on another host.
  ["lib/api/issues.ts", ["getSharedIssue"]],
  // Unauthenticated transport for the generated handoff claim before login exists.
  ["lib/agent-handoff.ts", ["exchangeAgentHandoff"]],
  // Public status page, not the Sentry API.
  ["lib/api/status-page.ts", true],
  // CLI binary downloads from release hosts.
  ["lib/binary.ts", true],
  // Delta upgrade patches from release hosts.
  ["lib/delta-upgrade.ts", true],
  // GitHub Container Registry, which hosts nightly builds.
  ["lib/ghcr.ts", true],
  // GitHub release notes.
  ["lib/release-notes.ts", true],
  // Sentry's release registry, not the Sentry API.
  ["lib/release-registry.ts", true],
  // Docs service, not the Sentry API.
  ["lib/docs-service.ts", true],
  // Games leaderboard Worker, not the Sentry API.
  ["lib/games/leaderboard-api.ts", true],
  // Objectstore upload transport, authorized by the upload-options token.
  ["lib/objectstore.ts", true],
]);

const MANUAL_API_REQUEST_NAME = /^(?:apiRequest\w*|customFetch)$/;

/** Name of the top-level declaration that contains `node`. */
function topLevelName(node) {
  let current = node;
  while (current.parent && current.parent.type !== "Program") {
    current = current.parent;
  }
  const declaration =
    current.type === "ExportNamedDeclaration" ? current.declaration : current;
  if (declaration?.type === "FunctionDeclaration") return declaration.id?.name;
  if (declaration?.type === "VariableDeclaration")
    return declaration.declarations[0]?.id?.name;
  return undefined;
}

/**
 * Flags a file may make required for `sentry-cli/no-dependent-flags`, keyed
 * by a path under `packages/cli/src/`. Each entry needs a reason.
 *
 * The list is frozen and only shrinks
 * (`test/lib/lint-rules/frozen-exceptions.test.ts`). Fix a new case
 * instead: infer the missing value, let the flag imply the other one, fold
 * it into the other flag's value, or take the value as a positional.
 */
export const DEPENDENT_FLAG_EXCEPTIONS = new Map([
  // A check-in's monitor_config needs a schedule (Relay's MonitorConfig and
  // Sentry's ConfigValidator). `monitor run` reads the monitor's current one
  // when logged in, but check-ins authenticate by DSN, so without a login the
  // other monitor settings still need --schedule.
  ["lib/envelope/checkin-builder.ts", ["--schedule"]],
]);

/**
 * Matches text that makes a flag depend on another, such as "requires
 * --release" or "only with --app-id", and captures the other flag.
 */
const DEPENDENT_FLAG_RE =
  /\b(?:requires|needs|ignored without|(?:can )?only (?:be used |works |applies |valid )?(?:with|alongside))\s+(?:the\s+)?`?(--[a-z][\w-]*)/gi;

/**
 * Matches text that makes a flag required at runtime, such as "--title is
 * required" or "Specify --index or --title", and captures the flag. A value
 * a command cannot run without belongs in a positional.
 */
const REQUIRED_FLAG_RE =
  /(?:`?(--[a-z][\w-]*)`? (?:is|are) required|\b(?:specify|provide) (?:either |one of )?`?(--[a-z][\w-]*)`?(?: <[^>]+>)? or --)/gi;

/**
 * Matches a flag `brief` that says a command cannot run without the flag, such
 * as "Required: GitHub organization". "Required for self-hosted" states a
 * condition and passes.
 */
const REQUIRED_BRIEF_RE = /^required\b(?! (?:for|on|when|if)\b)|\(required\)/i;

/** Matches a flag in what a `ContextError` says is missing. */
const FLAG_RE = /--[a-z]/;

/**
 * Flags that `text` makes required, by itself or by another flag, and
 * `allowed` does not list.
 */
function dependentFlags(text, allowed) {
  return [
    ...text.matchAll(DEPENDENT_FLAG_RE),
    ...text.matchAll(REQUIRED_FLAG_RE),
  ]
    .map((match) => match[1] ?? match[2])
    .filter((flag) => !allowed?.includes(flag));
}

/**
 * Whether `node` waits for time to pass: a sleep call, or a promised timer.
 * `abortableSleep` paces the streams that run until Ctrl+C, so it passes.
 */
function isSleep(node) {
  if (node.type === "NewExpression" && node.callee.name === "Promise")
    return containsIdentifier(node, "setTimeout");
  return (
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    /^(?:setTimeout|sleep\w*|delay)$/i.test(node.callee.name)
  );
}

/** Whether a loop awaits a sleep itself, outside the functions it creates. */
function sleepsInLoop(node) {
  if (!node || typeof node !== "object" || FUNCTION_TYPES.has(node.type))
    return false;
  if (node.type === "AwaitExpression" && isSleep(node.argument)) return true;
  return Object.entries(node).some(
    ([key, value]) => key !== "parent" && [value].flat().some(sleepsInLoop),
  );
}

/** Matches a regex source that names a git host, such as `github\\.com`. */
const GIT_HOST_RE = /(?:github|gitlab)\\?\.com|bitbucket\\?\.org/i;

/**
 * How many loops in a file wait for an API result without `poll()`, keyed by a
 * path under `packages/cli/src/`. The list is frozen and only shrinks
 * (`test/lib/lint-rules/frozen-exceptions.test.ts`).
 */
export const POLL_LOOP_EXCEPTIONS = new Map([
  ["commands/sourcemap/react-native/xcode.ts", 1],
  ["lib/api/chunk-upload.ts", 1],
  ["lib/api/dart-symbols.ts", 1],
  ["lib/api/debug-files.ts", 1],
  ["lib/api/preprod-artifacts.ts", 2],
  ["lib/api/proguard.ts", 1],
]);

/**
 * Code that waits for API results. `sentry local` waits for processes and
 * files instead.
 */
const POLLING_SCOPE_RE =
  /\/packages\/cli\/src\/((?:commands\/(?!local\/)|lib\/api\/).+)$/;

/**
 * Whether `node`, a `new ApiError(...)`, rewords an API failure: it reports a
 * 403, or copies another error's endpoint.
 */
function rewordsApiFailure(node) {
  const [, status, , endpoint] = node.arguments;
  return (
    (status?.type === "Literal" && status.value === 403) ||
    member(endpoint, "endpoint")
  );
}

/** The closest `if` statement around a node, or else the function. */
function enclosingBranch(node) {
  let current = node.parent;
  while (
    current &&
    current.type !== "IfStatement" &&
    !FUNCTION_TYPES.has(current.type)
  )
    current = current.parent;
  return current;
}

const LOCALE_DATE_METHODS = [
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
];

/**
 * Upload flags that every command defines from one shared constant in
 * `src/lib/upload-flags.ts`, keyed by flag name.
 */
const SHARED_UPLOAD_FLAGS = new Map([
  ["wait", "WAIT_FLAG"],
  ["no-wait", "NO_WAIT_FLAG"],
  ["ignore-file", "IGNORE_FILE_FLAG"],
  ["ext", "EXT_FLAG"],
  ["ignore", "IGNORE_FLAG"],
]);

/**
 * True unless `value` is an inline flag object. An inline object passes only
 * when it spreads the shared constant first and then overrides just `brief`.
 */
function usesSharedFlag(value, shared) {
  if (value.type !== "ObjectExpression") return true;
  const [first, ...rest] = value.properties;
  return (
    first?.type === "SpreadElement" &&
    first.argument.type === "Identifier" &&
    first.argument.name === shared &&
    rest.every(
      (p) =>
        p.type === "Property" &&
        !p.computed &&
        (p.key.name ?? p.key.value) === "brief",
    )
  );
}

const rules = {
  "no-silent-catch": rule(
    "Handle or report caught errors instead of discarding them.",
    (context, file, report) =>
      file.includes("/src/")
        ? {
            TryStatement(node) {
              if (
                node.handler &&
                silentBody(node.handler.body, node.handler.param)
              )
                report(node);
            },
            CallExpression(node) {
              if (!call(node, "catch")) return;
              const handler = node.arguments[0];
              if (
                handler?.type === "ArrowFunctionExpression" &&
                silentBody(handler.body, handler.params[0])
              )
                report(node);
            },
          }
        : {},
  ),
  // A raw capture skips the 4xx silencing and `api_error` context that
  // reportCliError() applies, so user errors pile into one issue (CLI-10).
  "no-raw-capture-exception": rule(
    "Report errors with reportCliError() from lib/error-reporting.js. A raw captureException skips the 4xx silencing and API error context.",
    (_context, file, report) =>
      file.includes("/src/") && !file.endsWith("/src/lib/error-reporting.ts")
        ? {
            ImportDeclaration(node) {
              if (!String(node.source.value).startsWith("@sentry/")) return;
              for (const specifier of node.specifiers) {
                if (specifier.imported?.name === "captureException")
                  report(specifier);
              }
            },
            CallExpression(node) {
              if (call(node, "captureException")) report(node);
            },
          }
        : {},
  ),
  "no-process-exit": rule(
    "Do not force the process to exit: it drops pending telemetry and piped " +
      "output. Release the handle that keeps the event loop alive (see " +
      "close-dispatcher.ts), or fix it in the dependency that owns it. " +
      "Signal, fatal error, and broken stream handlers may exit, with a " +
      "disable comment that says why.",
    (_context, file, report) =>
      file.includes("/src/")
        ? {
            MemberExpression(node) {
              if (
                member(node, "exit") &&
                (node.object.name === "process" ||
                  member(node.object, "process"))
              )
                report(node);
            },
          }
        : {},
  ),
  "no-stdout-write-in-commands": rule(
    "Yield CommandOutput instead of writing to stdout.",
    (_context, file, report) =>
      file.includes("/src/commands/")
        ? {
            CallExpression(node) {
              if (call(node, "write") && node.callee.object.name === "stdout")
                report(node);
            },
          }
        : {},
  ),
  "no-help-argument-checks-in-commands": rule(
    "Look `help` up as a real value first, then call throwIfHelpMatchedNothing when the lookup finds nothing.",
    (_context, file, report) => {
      if (!file.includes("/src/commands/")) return {};
      const isHelp = (node) =>
        node?.type === "Literal" && node.value === "help";
      return {
        BinaryExpression(node) {
          if (
            ["===", "!==", "==", "!="].includes(node.operator) &&
            (isHelp(node.left) || isHelp(node.right))
          )
            report(node);
        },
        SwitchCase(node) {
          if (isHelp(node.test)) report(node);
        },
        CallExpression(node) {
          if (
            node.callee.type === "Identifier" &&
            node.callee.name === "isHelpArgument"
          )
            report(node);
        },
      };
    },
  ),
  "no-process-stdout-in-commands": rule(
    "Use CommandOutput instead of process.stdout in commands.",
    (_context, file, report) =>
      file.includes("/src/commands/")
        ? {
            MemberExpression(node) {
              if (member(node, "stdout") && node.object.name === "process")
                report(node);
            },
          }
        : {},
  ),
  "no-stderr-write-in-commands": rule(
    "Use the tagged logger instead of writing to stderr.",
    (_context, file, report) =>
      file.includes("/src/commands/")
        ? {
            CallExpression(node) {
              if (call(node, "write") && node.callee.object.name === "stderr")
                report(node);
            },
          }
        : {},
  ),
  "no-raw-metadata-queries": rule(
    "Use the metadata helpers in db/utils.js.",
    (context, file, report) =>
      file.endsWith("utils.ts") || file.endsWith("migration.ts")
        ? {}
        : {
            CallExpression(node) {
              if (
                call(node, "query") &&
                node.arguments.length > 0 &&
                /(?:SELECT value FROM|DELETE FROM) (?:cache_)?metadata/.test(
                  context.sourceCode.getText(node.arguments[0]),
                )
              )
                report(node);
              if (
                node.callee.name === "runUpsert" &&
                (node.arguments[1]?.value === "metadata" ||
                  node.arguments[1]?.value === "cache_metadata")
              )
                report(node);
            },
          },
  ),
  "no-manual-transactions": rule(
    "Use db.transaction()() instead of manual transaction statements.",
    (context, file, report) =>
      !file.includes("/src/") ||
      file.endsWith("migration.ts") ||
      file.endsWith("db/sqlite.ts")
        ? {}
        : {
            CallExpression(node) {
              if (
                call(node, "exec") &&
                node.arguments.length > 0 &&
                /\b(?:BEGIN|COMMIT|ROLLBACK)\b/.test(
                  context.sourceCode.getText(node.arguments[0]),
                )
              )
                report(node);
            },
          },
  ),
  "no-inline-touch-cache": rule(
    "Use touchCacheEntry() instead of an inline last_accessed update.",
    (context, file, report) =>
      file.endsWith("utils.ts")
        ? {}
        : {
            CallExpression(node) {
              if (
                call(node, "run") &&
                call(node.callee.object, "query") &&
                node.callee.object.arguments.length > 0 &&
                /UPDATE .* SET last_accessed/.test(
                  context.sourceCode.getText(node.callee.object.arguments[0]),
                )
              )
                report(node);
            },
          },
  ),
  "no-args-join-in-release": rule(
    "Use the Stricli tuple positional instead of joining release args.",
    (_context, file, report) =>
      file.includes("/src/commands/release/")
        ? {
            CallExpression(node) {
              if (call(node, "join") && node.callee.object.name === "args")
                report(node);
            },
          }
        : {},
  ),
  "no-direct-target-resolution": rule(
    "Use a capability helper from resolve-target.ts.",
    (_context, file, report) =>
      file.includes("/src/commands/") && !file.endsWith("/issue/utils.ts")
        ? {
            CallExpression(node) {
              if (
                node.callee.name === "findProjectsBySlug" ||
                node.callee.name === "triageProjectNotFound" ||
                member(node.callee, "findProjectsBySlug") ||
                member(node.callee, "triageProjectNotFound")
              )
                report(node);
            },
          }
        : {},
  ),
  "require-target-resolution": rule(
    "Await `<target>.resolved`: it runs the target's resolver.",
    (_context, file, report) => {
      if (!file.includes("/src/commands/")) return {};
      const check = (node) => {
        for (const param of boundTargetParams(node)) {
          if (!readsProperty(node.body, param.name, "resolved")) report(param);
        }
      };
      return {
        FunctionDeclaration: check,
        FunctionExpression: check,
        ArrowFunctionExpression: check,
        ...bannedNames(
          file,
          UNBOUND_TARGET_PARSING,
          report,
          "Take the target as a bound positional (src/lib/target-positional.ts, boundArguments) instead of parsing it in func.",
        ),
      };
    },
  ),
  "no-ad-hoc-id-arguments": rule(
    "Parse ID positionals with parseIdArguments() and an ID_KINDS kind.",
    (_context, file, report) => {
      if (!file.includes("/src/") || file.endsWith("/lib/id-arguments.ts"))
        return {};
      return {
        ...bannedNames(file, AD_HOC_ID_PARSING, report),
        CallExpression(node) {
          if (
            ID_ARGUMENT_PARSERS.has(node.callee.name) &&
            !isIdKind(node.arguments[1])
          )
            report(node);
        },
      };
    },
  ),
  "require-completion-parser": rule(
    "Give every positional and value-taking flag a parser that declares its completion kind.",
    (context, file, report) => {
      if (!file.includes("/src/commands/") && !file.includes("/src/lib/"))
        return {};
      const exemptions =
        context.options[0]?.exemptions ?? COMPLETION_EXEMPTIONS;
      const exempt = (node) => {
        const parameter = parameterName(node);
        return exemptions.some(
          (entry) =>
            file.endsWith(`/packages/cli/${entry.file}`) &&
            entry.parameter === parameter,
        );
      };
      return {
        ObjectExpression(node) {
          const parse = objectProperty(node, "parse");
          if (!parse) return;
          // boundArguments({ kind, parse, resolve }): `kind` is the
          // completion kind, and `parse` reads every argument at once.
          if (objectProperty(node, "resolve")) {
            if (!objectProperty(node, "kind") && !exempt(node))
              report(
                node,
                "Give boundArguments a completion `kind` (ORG_PROJECT_TARGET, …).",
              );
            return;
          }
          const kind = objectProperty(node, "kind")?.value;
          const parsedFlag =
            kind?.type === "Literal" && kind.value === "parsed";
          if (!parsedFlag && !objectProperty(node, "brief")) return;
          const reason = untaggedParser(parse.value);
          if (reason && !exempt(node)) report(parse.value, reason);
        },
      };
    },
    [
      {
        type: "object",
        properties: { exemptions: { type: "array" } },
        additionalProperties: false,
      },
    ],
  ),
  "no-generic-is-record": rule(
    "Use a shape-specific guard instead of isRecord().",
    (_context, file, report) =>
      file.includes("/src/")
        ? {
            FunctionDeclaration(node) {
              if (node.id?.name === "isRecord") report(node);
            },
            VariableDeclarator(node) {
              if (
                node.id.name === "isRecord" &&
                ["ArrowFunctionExpression", "FunctionExpression"].includes(
                  node.init?.type,
                )
              )
                report(node);
            },
          }
        : {},
  ),
  "prefer-paginate-helper": rule(
    "Use paginate() from infrastructure.js instead of a raw limit.",
    (_context, file, report) =>
      file.includes("/src/") && !file.endsWith("/lib/api/infrastructure.ts")
        ? {
            CallExpression(node) {
              const limit = node.arguments[1];
              if (
                node.callee.name === "autoPaginate" &&
                (limit?.name === "limit" || member(limit, "limit"))
              )
                report(node);
            },
          }
        : {},
  ),
  "no-manual-api-request": rule(
    "Call the generated @sentry/api operation instead of apiRequest*/customFetch. Sanctioned exceptions live in MANUAL_API_REQUEST_EXCEPTIONS.",
    (_context, file, report) => {
      const index = file.indexOf("/packages/cli/src/");
      if (index === -1) return {};
      const exception = MANUAL_API_REQUEST_EXCEPTIONS.get(
        file.slice(index + "/packages/cli/src/".length),
      );
      if (exception === true) return {};
      return {
        Identifier(node) {
          if (!MANUAL_API_REQUEST_NAME.test(node.name)) return;
          const { parent } = node;
          if (
            parent.type === "ImportSpecifier" ||
            parent.type === "ExportSpecifier" ||
            parent.type === "TSTypeQuery" ||
            (parent.type === "MemberExpression" &&
              parent.property === node &&
              !parent.computed) ||
            exception?.includes(topLevelName(node))
          )
            return;
          report(node);
        },
      };
    },
  ),
  "no-namespace-import": rule(
    "Import only the names used by production code.",
    (_context, file, report) =>
      file.includes("/src/") || file.includes("/test/")
        ? {
            ImportNamespaceSpecifier(node) {
              report(node);
            },
          }
        : {},
  ),
  "no-examples-in-full-description": rule(
    "Move command examples from fullDescription to docs.examples.",
    (_context, file, report) =>
      file.includes("/src/commands/") || file.endsWith("/src/app.ts")
        ? {
            Property(node) {
              const key = node.key?.name ?? node.key?.value;
              if (
                key === "fullDescription" &&
                hasExamplesSection(staticText(node.value))
              )
                report(node);
            },
          }
        : {},
  ),
  "no-regex-markdown-parsing": rule(
    "Parse markdown structure with marked instead of regexes.",
    (_context, file, report) =>
      file.includes("/src/") || file.includes("/script/")
        ? {
            Literal(node) {
              if (MARKDOWN_STRUCTURE_RE.test(regexSource(node))) report(node);
            },
            NewExpression(node) {
              if (MARKDOWN_STRUCTURE_RE.test(regexSource(node))) report(node);
            },
          }
        : {},
  ),
  // A transform that drops `fields` makes `--fields` a silent no-op:
  // https://github.com/getsentry/toolkit/issues/1808
  "json-transform-uses-fields": rule(
    "A jsonTransform replaces the default --fields filtering, so it must read its fields parameter.",
    (_context, file, report) =>
      file.includes("/src/")
        ? {
            Program(program) {
              const functions = moduleFunctions(program);
              // Exported jsonTransform* helpers are shared by several
              // commands, so check them where they are defined.
              for (const [fnName, fn] of functions) {
                if (
                  fnName.startsWith("jsonTransform") &&
                  !readsFieldsParameter(fn)
                )
                  report(fn);
              }
              for (const property of jsonTransformProperties(program)) {
                const value = property.value;
                if (FUNCTION_TYPES.has(value.type)) {
                  if (!readsFieldsParameter(value)) report(property);
                } else if (value.type === "Identifier") {
                  // Imported transforms are checked in their own module.
                  const fn = functions.get(value.name);
                  if (
                    fn &&
                    !value.name.startsWith("jsonTransform") &&
                    !readsFieldsParameter(fn)
                  )
                    report(property);
                }
              }
            },
          }
        : {},
  ),
  "no-runtime-output-schema-imports": rule(
    "src/output-schemas/ is build-only: use `import type` from it, and import the field data from src/generated/output-schemas/.",
    (_context, file, report) => {
      if (!file.includes("/src/") || file.includes("/src/output-schemas/"))
        return {};
      const buildOnly = (source) =>
        typeof source === "string" &&
        /(?:^|\/)output-schemas\//.test(source) &&
        !/(?:^|\/)generated\/output-schemas\//.test(source);
      // Only `import type` / `export type` is erased whole. Under
      // `verbatimModuleSyntax`, `import { type X }` still loads the module.
      return {
        ImportDeclaration(node) {
          if (buildOnly(node.source.value) && node.importKind !== "type")
            report(node);
        },
        ExportNamedDeclaration(node) {
          if (buildOnly(node.source?.value) && node.exportKind !== "type")
            report(node);
        },
        ExportAllDeclaration(node) {
          if (buildOnly(node.source.value) && node.exportKind !== "type")
            report(node);
        },
        ImportExpression(node) {
          if (buildOnly(node.source.value)) report(node);
        },
      };
    },
  ),
  "no-hardcoded-sentry-command": rule(
    "Hints must name the program that is running (`npx sentry`, `sentry-mcp`, ...): write the command with the sentry`…` tag from lib/app-identity.js, as sentry`issue list`.",
    (_context, file, report) => {
      if (!file.includes("/src/")) return {};
      const check = (node, text) => {
        if (!namesSentryCommand(text) || isInvocationSafe(node)) return;
        report(node);
      };
      // The running program is known only once an entry point has started,
      // so a hint built at module load would still name `sentry`.
      const checkModuleLevel = (node) => {
        if (!hasFunctionAncestor(node))
          report(
            node,
            "Build the hint when it is shown, not at module load: the running program is not known yet. Keep a command in a constant or table as `() => sentry`…``.",
          );
      };
      return {
        TaggedTemplateExpression(node) {
          if (!isSentryTag(node)) return;
          checkModuleLevel(node);
          if (templateText(node.quasi).startsWith("sentry "))
            report(
              node,
              "The sentry`…` tag adds the program name; leave `sentry` out of the text.",
            );
        },
        Literal(node) {
          if (typeof node.value !== "string") return;
          if (isExampleStep(node)) {
            if (node.value.startsWith("sentry "))
              report(
                node,
                "Write example steps without the program name, as `issue list`: help, docs and skills each add it.",
              );
            return;
          }
          check(node, node.value);
        },
        TemplateLiteral(node) {
          if (!isSentryTag(node.parent)) check(node, templateText(node));
        },
      };
    },
  ),
  "no-inline-date-format": rule(
    "Format dates with formatLocalDateTime() or formatLocalTime() from " +
      "src/lib/formatters/time-utils.ts instead of calling toLocale*String() " +
      "on a new Date. The helpers name the timestamp unit and render a dash " +
      "for missing or invalid dates.",
    (_context, file, report) =>
      file.includes("/src/") && !file.endsWith("/formatters/time-utils.ts")
        ? {
            CallExpression(node) {
              if (
                LOCALE_DATE_METHODS.some((method) => call(node, method)) &&
                node.callee.object.type === "NewExpression" &&
                node.callee.object.callee.name === "Date"
              )
                report(node);
            },
          }
        : {},
  ),
  "no-ad-hoc-timestamp-parse": rule(
    "Parse user-typed timestamps with parseTimestamp() (flag parser) or " +
      "tryParseTimestamp() from src/lib/time-range.ts instead of Date.parse() " +
      "or new Date(flags.…). They take the same formats everywhere: Unix " +
      "seconds or milliseconds, ISO 8601, and RFC 2822.",
    (_context, file, report) =>
      file.includes("/src/commands/")
        ? {
            CallExpression(node) {
              if (
                call(node, "parse") &&
                node.callee.object.type === "Identifier" &&
                node.callee.object.name === "Date"
              )
                report(node);
            },
            NewExpression(node) {
              const [arg] = node.arguments;
              if (
                node.callee.type === "Identifier" &&
                node.callee.name === "Date" &&
                arg?.type === "MemberExpression" &&
                arg.object.type === "Identifier" &&
                arg.object.name === "flags"
              )
                report(node);
            },
          }
        : {},
  ),
  "keep-api-error-reason": rule(
    "This replaces Sentry's error and drops the reason it gave. Use " +
      "explainApiError() from src/lib/errors.ts, which shows that reason " +
      "before your advice, or pass on the error's `detail`.",
    (_context, file, report) =>
      file.includes("/packages/cli/src/") &&
      !file.endsWith("/src/lib/errors.ts")
        ? {
            NewExpression(node) {
              if (
                node.callee.type === "Identifier" &&
                node.callee.name === "ApiError" &&
                rewordsApiFailure(node) &&
                !someNode(enclosingBranch(node), (n) => member(n, "detail"))
              )
                report(node);
            },
          }
        : {},
  ),
  "no-dependent-flags": rule(
    "No flag may be required, by itself or by another flag. Infer the " +
      "missing value, let this flag imply the other one, fold it into the " +
      "other flag's value, or take a value the command cannot run without " +
      "as a positional. Sanctioned exceptions live in " +
      "DEPENDENT_FLAG_EXCEPTIONS.",
    (_context, file, report) => {
      const index = file.indexOf("/packages/cli/src/");
      if (index === -1) return {};
      const allowed = DEPENDENT_FLAG_EXCEPTIONS.get(
        file.slice(index + "/packages/cli/src/".length),
      );
      const check = (node, text) => {
        if (dependentFlags(text, allowed).length > 0) report(node);
      };
      const checkError = (node) => {
        const { callee } = node;
        if (callee.type !== "Identifier") return;
        const text = staticText(node.arguments[0]);
        if (callee.name === "ContextError" && FLAG_RE.test(text)) report(node);
        if (
          callee.name === "ValidationError" ||
          callee.name === "validationError"
        )
          check(node, text);
      };
      return {
        Property(node) {
          if (node.computed || propertyKey(node) !== "brief") return;
          const text = staticText(node.value);
          if (isFlagDefinition(node.parent) && REQUIRED_BRIEF_RE.test(text))
            report(node);
          else check(node, text);
        },
        NewExpression: checkError,
        CallExpression: checkError,
      };
    },
  ),
  "short-full-description": rule(
    `Keep fullDescription to ${MAX_DESCRIPTION_WORDS} words: what the command ` +
      "does and what the user has to do. State each fact once, and leave out " +
      "what a flag's brief, an example, or the command's own output says.",
    (_context, file, report) => {
      const [, path] = file.split("/packages/cli/src/commands/");
      if (!path) return {};
      const allowed = LONG_DESCRIPTION_EXCEPTIONS.has(path);
      return {
        Property(node) {
          if (node.computed || propertyKey(node) !== "fullDescription") return;
          const words = staticText(node.value).match(/\S+/g)?.length ?? 0;
          if (words > MAX_DESCRIPTION_WORDS && !allowed) report(node);
        },
      };
    },
  ),
  "no-git-host-regex": rule(
    "Read a git remote with getRemoteHost() and parseRemoteUrl() from " +
      "src/lib/git.ts, which handle HTTPS, SSH, and git@host:path remotes. " +
      "For a web URL, compare `new URL(value).hostname`.",
    (_context, file, report) => {
      if (!file.includes("/packages/cli/src/")) return {};
      const check = (node) => {
        if (GIT_HOST_RE.test(regexSource(node))) report(node);
      };
      return { Literal: check, NewExpression: check };
    },
  ),
  "use-poll-helper": rule(
    "Wait for an API result with poll() from src/lib/polling.ts instead of " +
      "sleeping in a loop. Return null from `fetchState` to keep waiting " +
      "after an error that may pass.",
    (_context, file, report) => {
      const path = POLLING_SCOPE_RE.exec(file)?.[1];
      if (!path) return {};
      let allowed = POLL_LOOP_EXCEPTIONS.get(path) ?? 0;
      const check = (node) => {
        // A loop that counts up is a bounded retry.
        if (!node.update && sleepsInLoop(node.body) && allowed-- <= 0)
          report(node);
      };
      return {
        ForStatement: check,
        WhileStatement: check,
        DoWhileStatement: check,
      };
    },
  ),
  "use-shared-upload-flags": rule(
    "Define --wait, --no-wait, --ignore-file, --ext and --ignore with " +
      "WAIT_FLAG, NO_WAIT_FLAG, IGNORE_FILE_FLAG, EXT_FLAG and IGNORE_FLAG " +
      "from src/lib/upload-flags.ts so the upload commands cannot diverge. " +
      "Spread the constant and override only `brief` when a command needs " +
      "its own help text.",
    (_context, file, report) =>
      file.includes("/src/commands/")
        ? {
            Property(node) {
              if (node.computed) return;
              const shared = SHARED_UPLOAD_FLAGS.get(
                node.key.name ?? node.key.value,
              );
              if (shared && !usesSharedFlag(node.value, shared)) report(node);
            },
          }
        : {},
  ),
  "no-skipped-tests": rule(
    "Do not leave disabled tests in the suite.",
    (_context, file, report) =>
      file.includes("/test/")
        ? {
            CallExpression(node) {
              if (
                member(node.callee, "skip") &&
                ["test", "it", "describe"].includes(node.callee.object.name)
              )
                report(node);
            },
          }
        : {},
  ),
};

export default { meta: { name }, rules };
