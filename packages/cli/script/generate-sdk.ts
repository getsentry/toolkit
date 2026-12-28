/**
 * Generate typed SDK methods from the Stricli command tree.
 *
 * Walks the ENTIRE route tree via introspection, extracts flag definitions
 * and JSON schemas, and generates src/sdk.generated.ts with typed parameter
 * interfaces and method implementations that call invokeCommand() directly.
 *
 * Output is built with the TypeScript compiler's AST factory and printer rather
 * than string templates, so names, string literals, and JSDoc are always escaped.
 * The `SentrySDK` type is built once and emitted into both src/sdk.generated.ts
 * (where the implementation is checked against it) and src/sdk.generated.d.cts
 * (the published declarations), so the two cannot drift apart.
 *
 * Zero manual config — all commands are auto-discovered.
 *
 * Run: pnpm ts script/generate.ts sdk
 */

import { writeFile } from "node:fs/promises";
import ts from "@typescript/typescript6";
import { routes } from "../src/app.js";
import type { JsonShape } from "../src/lib/formatters/output.js";
import {
  type Command,
  type FlagDef,
  isCommand,
  isRouteMap,
  type RouteMap,
} from "../src/lib/introspect.js";
import {
  access,
  f,
  optionalAccess,
  printNodes,
  propertyName,
  stringLiteralUnion,
  typeRef,
  withJsDoc,
} from "./ts-codegen.js";
import { logger } from "../src/lib/logger.js";
import { sdkParamsOf } from "../src/lib/positional-parse.js";
import { streamingModeOf } from "../src/lib/streaming-commands.js";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Flags that are internal to the CLI framework — never exposed as SDK params */
const INTERNAL_FLAGS = new Set([
  "json",
  "web",
  "fresh",
  "compact",
  "log-level",
  "verbose",
  "fields",
]);

/** Regex for stripping angle-bracket/ellipsis decorators from placeholder names */
const PLACEHOLDER_CLEAN_RE = /[<>.]/g;

/** Name of the generated type describing the whole SDK method tree. */
const SDK_TYPE_NAME = "SentrySDK";

/**
 * Commands renamed after they shipped, as the path of their group, the old
 * name, and the new one. The CLI still routes the old name (a hidden route or
 * an alias), and the SDK keeps it as a deprecated alias of the new one, along
 * with the old names of its types.
 */
const RENAMED_COMMANDS: readonly (readonly [
  group: readonly string[],
  oldName: string,
  newName: string,
])[] = [
  [[], "code-mappings", "code-mapping"],
  [[], "debug-files", "debug-file"],
  [[], "snapshots", "snapshot"],
  [["issue"], "priority", "prioritize"],
  [["status"], "show", "view"],
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Discovered command with its route path and metadata. */
type DiscoveredCommand = {
  /** Route path segments (e.g., ["org", "list"]) */
  path: string[];
  /** The Stricli command object */
  command: Command;
};

/** Extracted SDK flag info. */
type SdkFlagInfo = {
  name: string;
  kind: "boolean" | "parsed" | "enum";
  type: ts.TypeNode;
  optional: boolean;
  brief?: string | undefined;
};

// ---------------------------------------------------------------------------
// Route Tree Walking
// ---------------------------------------------------------------------------

/**
 * Recursively discover all visible commands in the route tree.
 * Skips hidden routes (plural aliases, internal commands).
 */
function discoverCommands(
  target: RouteMap | Command,
  pathPrefix: string[],
): DiscoveredCommand[] {
  if (isCommand(target)) {
    return [{ path: pathPrefix, command: target }];
  }

  if (!isRouteMap(target)) {
    return [];
  }

  const results: DiscoveredCommand[] = [];
  for (const entry of target.getAllEntries()) {
    if (entry.hidden) {
      continue;
    }
    const childPath = [...pathPrefix, entry.name.original];
    results.push(...discoverCommands(entry.target, childPath));
  }
  return results;
}

// ---------------------------------------------------------------------------
// Flag Extraction
// ---------------------------------------------------------------------------

/** Infer the TypeScript type for a single flag definition. */
function inferFlagType(def: FlagDef): {
  type: ts.TypeNode;
  kind: SdkFlagInfo["kind"];
} {
  if (def.kind === "boolean") {
    return {
      type: f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
      kind: "boolean",
    };
  }

  const stringType = f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);

  if (def.kind === "enum") {
    const enumDef = def as FlagDef & { values?: readonly string[] };
    return {
      type: enumDef.values ? stringLiteralUnion(enumDef.values) : stringType,
      kind: "enum",
    };
  }

  // Optional numeric flags may have no parser default; their placeholder
  // preserves the input type without making the default appear explicit.
  const numberType = f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
  if (def.placeholder === "number") {
    return { type: numberType, kind: "parsed" };
  }
  if (def.default !== undefined && typeof def.default === "number") {
    return { type: numberType, kind: "parsed" };
  }
  if (def.default !== undefined && typeof def.default === "string") {
    const numVal = Number(def.default);
    if (!Number.isNaN(numVal) && def.default !== "") {
      return { type: numberType, kind: "parsed" };
    }
  }
  return { type: stringType, kind: "parsed" };
}

/** Extract SDK-relevant flag info from a Stricli Command's parameters. */
function extractSdkFlags(command: Command): SdkFlagInfo[] {
  const flagDefs = command.parameters.flags;
  if (!flagDefs) {
    return [];
  }

  const flags: SdkFlagInfo[] = [];

  for (const [name, def] of Object.entries(flagDefs)) {
    if (INTERNAL_FLAGS.has(name)) {
      continue;
    }
    if (def.hidden) {
      continue;
    }

    const { type, kind } = inferFlagType(def);
    const optional = def.optional === true || def.default !== undefined;

    flags.push({
      name,
      kind,
      // `sdk-invoke` wraps a single value of a variadic flag in an array.
      type: def.variadic
        ? f.createUnionTypeNode([type, typeRef("Array", [type])])
        : type,
      optional,
      brief: def.brief,
    });
  }

  return flags;
}

// ---------------------------------------------------------------------------
// Positional Handling
// ---------------------------------------------------------------------------

/**
 * Derive positional parameter info from the command's positional placeholder.
 *
 * - No positional → null
 * - Single or compound placeholder → { name, variadic: false }
 * - Variadic (e.g., "<args...>") → { name, variadic: true }
 */
/** One entry of a tuple positional, mapped to its own SDK param. */
type PositionalEntry = { name: string; brief?: string | undefined };

type PositionalInfo =
  | null
  | { entries: PositionalEntry[]; variadic: false }
  | { name: string; variadic: true };

function derivePositional(command: Command): PositionalInfo {
  const params = command.parameters.positional;
  if (!params) {
    return null;
  }

  const named = sdkParamsOf(params);
  if (named) {
    return {
      entries: named.map(({ name, brief }) => ({ name, brief })),
      variadic: false,
    };
  }

  if (params.kind === "array") {
    const raw = params.parameter.placeholder ?? "args";
    const name = raw.replace(PLACEHOLDER_CLEAN_RE, "");
    return { name, variadic: true };
  }

  if (params.parameters.length > 0) {
    // One param per tuple entry. A compound placeholder is a single entry whose own parser
    // splits it ("org/version" → orgVersion), but separate entries are separate argv tokens:
    // joining them into one param made every multi-positional command unusable, because the
    // whole string arrived as argv[0] and the remaining arguments were simply missing.
    const entries = params.parameters.map((p, i) => ({
      name: (p.placeholder ?? `arg${i}`).replace(PLACEHOLDER_CLEAN_RE, ""),
      brief: p.brief,
    }));
    return { entries, variadic: false };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Return Type Generation from __jsonFields
// ---------------------------------------------------------------------------

/** Map a single schema field type name to a TypeScript type node. */
function schemaTypeNode(schemaType: string): ts.TypeNode {
  switch (schemaType) {
    case "string":
      return f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
    case "number":
      return f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
    case "boolean":
      return f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword);
    case "object":
      return typeRef("Record", [
        f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
        f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
      ]);
    case "array":
      return f.createArrayTypeNode(
        f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
      );
    case "null":
      return f.createLiteralTypeNode(f.createNull());
    default:
      return f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  }
}

/** Map a schema field type string (possibly a `" | "` union) to a type node. */
function schemaFieldType(schemaType: string): ts.TypeNode {
  const parts = schemaType.split(" | ").map((t) => schemaTypeNode(t.trim()));
  return parts.length === 1 && parts[0]
    ? parts[0]
    : f.createUnionTypeNode(parts);
}

/** `export type Name = { ...members };` */
function exportedObjectType(
  name: string,
  members: ts.TypeElement[],
): ts.TypeAliasDeclaration {
  return f.createTypeAliasDeclaration(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    name,
    undefined,
    f.createTypeLiteralNode(members),
  );
}

/** A property signature (`name?: type;`) with an optional JSDoc. */
function propertySignature(
  name: string,
  optional: boolean,
  type: ts.TypeNode,
  doc?: string,
): ts.PropertySignature {
  return withJsDoc(
    f.createPropertySignature(
      undefined,
      propertyName(name),
      optional ? f.createToken(ts.SyntaxKind.QuestionToken) : undefined,
      type,
    ),
    doc,
  );
}

/** Name of the generated type of a paginated list's JSON envelope. */
const LIST_ENVELOPE_TYPE_NAME = "ListEnvelope";

/**
 * `export type ListEnvelope<T> = { data: T[]; ... }`: the JSON envelope a
 * paginated list writes (`jsonTransformListResult` and the list commands'
 * own transforms). Other keys some commands add are left out.
 */
function buildListEnvelopeType(): ts.TypeAliasDeclaration {
  return withJsDoc(
    f.createTypeAliasDeclaration(
      [f.createModifier(ts.SyntaxKind.ExportKeyword)],
      LIST_ENVELOPE_TYPE_NAME,
      [f.createTypeParameterDeclaration(undefined, "T")],
      f.createTypeLiteralNode([
        propertySignature(
          "data",
          false,
          f.createArrayTypeNode(typeRef("T")),
          "The items of this page",
        ),
        propertySignature(
          "hasMore",
          false,
          f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
          "Whether a next page exists",
        ),
        propertySignature(
          "hasPrev",
          true,
          f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
          "Whether a previous page exists. Absent on lists that only page forward, such as `log list`",
        ),
        propertySignature(
          "nextCursor",
          true,
          f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          "Cursor of the next page; pass it as `cursor` to fetch that page",
        ),
        propertySignature(
          "errors",
          true,
          f.createArrayTypeNode(
            f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
          ),
          "Errors of the targets that failed while others returned items",
        ),
      ]),
    ),
    "JSON envelope of one page of a paginated list command.",
  );
}

/**
 * The result type of a list, from the type of its items and its
 * {@link JsonShape}: `Item[]`, `ListEnvelope<Item>`, or either one.
 */
function listResultType(shape: JsonShape, itemTypeName: string): ts.TypeNode {
  const array = f.createArrayTypeNode(typeRef(itemTypeName));
  const envelope = typeRef(LIST_ENVELOPE_TYPE_NAME, [typeRef(itemTypeName)]);
  switch (shape) {
    case "array":
      return array;
    case "list":
      return envelope;
    case "list-or-array":
      return f.createUnionTypeNode([envelope, array]);
    default:
      throw new Error(`Unknown JSON shape: ${shape satisfies never}`);
  }
}

/**
 * Build the result type from a command's __jsonFields, which describe one
 * item when the command's schema is wrapped in a list shape. A list gets an
 * `<Name>Item` type for the item and a `<Name>Result` type that wraps it.
 * Returns an empty list if no output schema is attached.
 */
function buildReturnTypes(
  command: Command,
  typeName: string,
): ts.TypeAliasDeclaration[] {
  const fields = command.__jsonFields;
  if (!fields?.length) {
    return [];
  }

  const shape = command.__jsonShape;
  const itemTypeName = shape ? `${typeName}Item` : `${typeName}Result`;
  const itemType = exportedObjectType(
    itemTypeName,
    fields.map((field) =>
      propertySignature(
        field.name,
        field.optional,
        schemaFieldType(field.type),
        field.description,
      ),
    ),
  );
  if (!shape) {
    return [itemType];
  }
  return [
    itemType,
    f.createTypeAliasDeclaration(
      [f.createModifier(ts.SyntaxKind.ExportKeyword)],
      `${typeName}Result`,
      undefined,
      listResultType(shape, itemTypeName),
    ),
  ];
}

// ---------------------------------------------------------------------------
// Code Generation Helpers
// ---------------------------------------------------------------------------

/** Capitalize a string, converting kebab-case to PascalCase ("auth-token" → "AuthToken"). */
function capitalize(s: string): string {
  return s.replace(/(^|-)([a-z])/g, (_, _sep, c: string) => c.toUpperCase());
}

/** Regex for converting kebab-case to camelCase */
const KEBAB_TO_CAMEL_RE = /-([a-z])/g;

/** Regex for converting slash-separated to camelCase */
const SLASH_TO_CAMEL_RE = /\/([a-z])/g;

function camelCase(s: string): string {
  return s
    .replace(SLASH_TO_CAMEL_RE, (_, c) => c.toUpperCase())
    .replace(KEBAB_TO_CAMEL_RE, (_, c) => c.toUpperCase());
}

/** Build a PascalCase type name from path segments (e.g., ["org", "list"] → "OrgList") */
function buildTypeName(path: string[]): string {
  return path.map(capitalize).join("");
}

/** Build the params type for a command, or null if it takes no named params. */
function buildParamsType(
  typeName: string,
  positional: PositionalInfo,
  flags: SdkFlagInfo[],
): ts.TypeAliasDeclaration | null {
  const members: ts.TypeElement[] = [];

  if (positional && !positional.variadic) {
    for (const entry of positional.entries) {
      members.push(
        propertySignature(
          camelCase(entry.name),
          true,
          f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          entry.brief ?? "Positional argument",
        ),
      );
    }
  }

  for (const flag of flags) {
    members.push(
      propertySignature(
        camelCase(flag.name),
        flag.optional,
        flag.type,
        flag.brief,
      ),
    );
  }

  return members.length > 0 ? exportedObjectType(typeName, members) : null;
}

// ---------------------------------------------------------------------------
// SDK Methods
// ---------------------------------------------------------------------------

/** Everything needed to emit one SDK method's signature and implementation. */
type SdkMethod = {
  path: string[];
  brief: string;
  positional: PositionalInfo;
  flags: SdkFlagInfo[];
  /** Flags that switch the command into streaming mode (`AsyncIterable` result). */
  streamingFlags: SdkFlagInfo[];
  /** Whether the command always streams (`log tail`), whatever its flags. */
  alwaysStreams: boolean;
  /** Name of the params type, when the command has named params. */
  paramsTypeName?: string | undefined;
  /** Whether a required flag makes the params object mandatory. */
  paramsRequired: boolean;
  /** Name of the schema-derived result type, or `unknown` when there is none. */
  resultTypeName?: string | undefined;
};

/** `AsyncIterable<unknown>`, the result of a streaming call. */
function asyncIterableType(): ts.TypeNode {
  return typeRef("AsyncIterable", [
    f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
  ]);
}

/** The method's result type (`FooResult`, or `unknown`). */
function resultType(method: SdkMethod): ts.TypeNode {
  return method.resultTypeName
    ? typeRef(method.resultTypeName)
    : f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
}

/** `...positional: string[]` */
function restPositionalParameter(): ts.ParameterDeclaration {
  return f.createParameterDeclaration(
    undefined,
    f.createToken(ts.SyntaxKind.DotDotDotToken),
    "positional",
    undefined,
    f.createArrayTypeNode(f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)),
  );
}

/**
 * The method's parameter list: an optional or required params object followed by
 * `...positional` for variadic commands. `paramsType` overrides the params object type,
 * which the streaming overload uses to require its streaming flag.
 */
function methodParameters(
  method: SdkMethod,
  paramsType?: ts.TypeNode,
): ts.ParameterDeclaration[] {
  const parameters: ts.ParameterDeclaration[] = [];
  const type =
    paramsType ??
    (method.paramsTypeName ? typeRef(method.paramsTypeName) : undefined);
  if (type) {
    const optional = !(paramsType || method.paramsRequired);
    parameters.push(
      f.createParameterDeclaration(
        undefined,
        undefined,
        "params",
        optional ? f.createToken(ts.SyntaxKind.QuestionToken) : undefined,
        type,
      ),
    );
  }
  if (method.positional?.variadic) {
    parameters.push(restPositionalParameter());
  }
  return parameters;
}

/**
 * Params type for the streaming overload: the regular params with every streaming
 * flag required (`DashboardViewParams & { refresh: string }`).
 */
function streamingParamsType(method: SdkMethod): ts.TypeNode {
  const base = method.paramsTypeName
    ? typeRef(method.paramsTypeName)
    : typeRef("Record", [
        f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
        f.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
      ]);
  const required = f.createTypeLiteralNode(
    method.streamingFlags.map((flag) =>
      propertySignature(camelCase(flag.name), false, flag.type),
    ),
  );
  ts.setEmitFlags(required, ts.EmitFlags.SingleLine);
  return f.createIntersectionTypeNode([base, required]);
}

/**
 * The method's member in the `SentrySDK` type. Streaming commands get two call
 * signatures: passing a streaming flag returns an `AsyncIterable`, otherwise a `Promise`.
 */
function methodTypeMember(method: SdkMethod, name: string): ts.TypeElement {
  if (method.alwaysStreams) {
    return withJsDoc(
      f.createMethodSignature(
        undefined,
        propertyName(name),
        undefined,
        undefined,
        methodParameters(method),
        asyncIterableType(),
      ),
      method.brief,
    );
  }

  const promise = typeRef("Promise", [resultType(method)]);

  if (method.streamingFlags.length === 0) {
    return withJsDoc(
      f.createMethodSignature(
        undefined,
        propertyName(name),
        undefined,
        undefined,
        methodParameters(method),
        promise,
      ),
      method.brief,
    );
  }

  const overloads = f.createTypeLiteralNode([
    f.createCallSignature(
      undefined,
      methodParameters(method, streamingParamsType(method)),
      asyncIterableType(),
    ),
    f.createCallSignature(undefined, methodParameters(method), promise),
  ]);
  return propertySignature(name, false, overloads, method.brief);
}

/** The positional-args expression passed to `invoke`. */
function positionalArgs(positional: PositionalInfo): ts.Expression {
  if (!positional) {
    return f.createArrayLiteralExpression([]);
  }
  if (positional.variadic) {
    return f.createIdentifier("positional");
  }
  if (positional.entries.length === 1) {
    const name = camelCase(positional.entries[0]?.name ?? "");
    return f.createConditionalExpression(
      optionalAccess("params", name),
      f.createToken(ts.SyntaxKind.QuestionToken),
      f.createArrayLiteralExpression([access("params", name)]),
      f.createToken(ts.SyntaxKind.ColonToken),
      f.createArrayLiteralExpression([]),
    );
  }
  // Arity matters here, so the values cannot simply be filtered: dropping an omitted
  // entry would shift every later argument into the wrong slot.
  return f.createCallExpression(
    f.createIdentifier("positionals"),
    undefined,
    positional.entries.map((entry) =>
      optionalAccess("params", camelCase(entry.name)),
    ),
  );
}

/**
 * `invoke<Result>(path, flags, positional[, { streaming }])`. `streaming` picks
 * `meta`: `"runtime"` passes the local `streaming` variable, `"always"` passes
 * `true`, and omitting it passes no `meta` for commands that never stream.
 */
function invokeCall(
  method: SdkMethod,
  streaming?: "runtime" | "always",
): ts.CallExpression {
  const path = f.createArrayLiteralExpression(
    method.path.map((segment) => f.createStringLiteral(segment)),
  );
  const flags = f.createObjectLiteralExpression(
    method.flags.map((flag) =>
      f.createPropertyAssignment(
        propertyName(flag.name),
        optionalAccess("params", camelCase(flag.name)),
      ),
    ),
  );
  const args = [path, flags, positionalArgs(method.positional)];
  if (streaming) {
    args.push(
      f.createObjectLiteralExpression([
        streaming === "always"
          ? f.createPropertyAssignment("streaming", f.createTrue())
          : f.createShorthandPropertyAssignment("streaming"),
      ]),
    );
  }
  return f.createCallExpression(
    f.createIdentifier("invoke"),
    [resultType(method)],
    args,
  );
}

/** `SentrySDK["a"]["b"]` — the declared type of the method at `path`. */
function sdkMemberType(path: string[]): ts.TypeNode {
  return path.reduce<ts.TypeNode>(
    (type, segment) =>
      f.createIndexedAccessTypeNode(
        type,
        f.createLiteralTypeNode(f.createStringLiteral(segment)),
      ),
    typeRef(SDK_TYPE_NAME),
  );
}

/**
 * The method's implementation inside `createSDKMethods`.
 *
 * Regular commands narrow the invoker's `Promise | AsyncIterable` union to a `Promise`,
 * since they never pass `meta.streaming`; always-streaming commands narrow it to the
 * `AsyncIterable`. Streaming commands decide at runtime whether a
 * streaming flag is present; a single arrow cannot express their overloads, so it is
 * asserted to the overloaded type declared in `SentrySDK`.
 */
function methodImplementation(method: SdkMethod): ts.Expression {
  if (method.alwaysStreams) {
    const iterable = asyncIterableType();
    return f.createArrowFunction(
      undefined,
      undefined,
      methodParameters(method),
      iterable,
      undefined,
      f.createAsExpression(invokeCall(method, "always"), iterable),
    );
  }

  const promise = typeRef("Promise", [resultType(method)]);

  if (method.streamingFlags.length === 0) {
    return f.createArrowFunction(
      undefined,
      undefined,
      methodParameters(method),
      promise,
      undefined,
      f.createAsExpression(invokeCall(method), promise),
    );
  }

  const isStreaming = method.streamingFlags
    .map((flag) =>
      f.createStrictInequality(
        optionalAccess("params", camelCase(flag.name)),
        f.createIdentifier("undefined"),
      ),
    )
    .reduce((left, right) => f.createLogicalOr(left, right));

  const body = f.createBlock(
    [
      f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [
            f.createVariableDeclaration(
              "streaming",
              undefined,
              undefined,
              isStreaming,
            ),
          ],
          ts.NodeFlags.Const,
        ),
      ),
      f.createReturnStatement(invokeCall(method, "runtime")),
    ],
    true,
  );

  const arrow = f.createArrowFunction(
    undefined,
    undefined,
    methodParameters(method),
    undefined,
    undefined,
    body,
  );
  return f.createAsExpression(
    f.createParenthesizedExpression(arrow),
    sdkMemberType(method.path),
  );
}

// ---------------------------------------------------------------------------
// Namespace Tree
// ---------------------------------------------------------------------------

/**
 * A node in the namespace tree. Methods are leaves; children are nested namespaces.
 * Path ["dashboard", "widget", "add"] → root.children["dashboard"].children["widget"].methods["add"]
 */
type NamespaceNode = {
  methods: Map<string, SdkMethod>;
  children: Map<string, NamespaceNode>;
};

function createNamespaceNode(): NamespaceNode {
  return { methods: new Map(), children: new Map() };
}

/** Insert a method into the namespace tree at its route path. */
function insertMethod(tree: NamespaceNode, method: SdkMethod): void {
  const leafName = method.path.at(-1);
  if (!leafName) {
    return;
  }

  let node = tree;
  for (const part of method.path.slice(0, -1)) {
    let child = node.children.get(part);
    if (!child) {
      child = createNamespaceNode();
      node.children.set(part, child);
    }
    node = child;
  }
  node.methods.set(leafName, method);
}

/**
 * The camelCase aliases of a node's kebab-case commands and groups, such as
 * `debugFile` for `debug-file`, as `[alias, name]` pairs.
 */
function camelAliases(node: NamespaceNode, path: string[]): [string, string][] {
  const aliases: [string, string][] = [];
  for (const name of [...node.methods.keys(), ...node.children.keys()]) {
    const alias = camelCase(name);
    if (alias === name) {
      continue;
    }
    if (node.methods.has(alias) || node.children.has(alias)) {
      throw new Error(
        `SDK alias \`${alias}\` of \`${[...path, name].join(" ")}\` collides with a command`,
      );
    }
    aliases.push([alias, name]);
  }
  return aliases;
}

/**
 * The old names of a node's renamed commands and groups, as `[old, new]`
 * pairs, with the camelCase spelling of a kebab-case old name. Fails when a new name is missing or an old one is still in use, so a
 * stale entry in `RENAMED_COMMANDS` breaks the build.
 */
function renamedAliases(
  node: NamespaceNode,
  path: string[],
): [string, string][] {
  const group = path.join(" ");
  return RENAMED_COMMANDS.filter(
    ([parent]) => parent.join(" ") === group,
  ).flatMap(([, oldName, newName]) => {
    const has = (name: string) =>
      node.methods.has(name) || node.children.has(name);
    if (!has(newName) || has(oldName)) {
      throw new Error(
        `RENAMED_COMMANDS: \`${[...path, oldName].join(" ")}\` → \`${newName}\` needs \`${newName}\` and no \`${oldName}\``,
      );
    }
    const aliases: [string, string][] = [[oldName, newName]];
    const camelOldName = camelCase(oldName);
    if (camelOldName !== oldName && !has(camelOldName)) {
      aliases.push([camelOldName, newName]);
    }
    return aliases;
  });
}

/** The path with its renamed group or command under its old name, if any. */
function oldPathOf(path: string[]): string[] | undefined {
  for (const [parent, oldName, newName] of RENAMED_COMMANDS) {
    if (
      path.length > parent.length &&
      parent.every((segment, index) => path[index] === segment) &&
      path[parent.length] === newName
    ) {
      return path.with(parent.length, oldName);
    }
  }
  return;
}

/** `/** @deprecated Use \`NewName\`. *\/ export type OldName = NewName;` */
function deprecatedTypeAlias(
  oldName: string,
  newName: string,
): ts.TypeAliasDeclaration {
  return withJsDoc(
    f.createTypeAliasDeclaration(
      [f.createModifier(ts.SyntaxKind.ExportKeyword)],
      oldName,
      undefined,
      typeRef(newName),
    ),
    `@deprecated Use \`${newName}\`.`,
  );
}

/** Build the `SentrySDK` object type for a namespace node (recursive). */
function namespaceType(
  node: NamespaceNode,
  path: string[] = [],
): ts.TypeLiteralNode {
  const members: ts.TypeElement[] = [];
  for (const [name, method] of node.methods) {
    members.push(methodTypeMember(method, name));
  }
  for (const [name, child] of node.children) {
    members.push(
      propertySignature(name, false, namespaceType(child, [...path, name])),
    );
  }
  for (const [alias, name] of camelAliases(node, path)) {
    members.push(
      propertySignature(
        alias,
        false,
        sdkMemberType([...path, name]),
        `Alias of \`${name}\`.`,
      ),
    );
  }
  for (const [oldName, newName] of renamedAliases(node, path)) {
    members.push(
      propertySignature(
        oldName,
        false,
        sdkMemberType([...path, newName]),
        `@deprecated Use \`${newName}\`.`,
      ),
    );
  }
  return f.createTypeLiteralNode(members);
}

/** Build the method-tree object literal for a namespace node (recursive). */
function namespaceObject(
  node: NamespaceNode,
  path: string[] = [],
): ts.ObjectLiteralExpression {
  const properties: ts.ObjectLiteralElementLike[] = [];
  for (const [name, method] of node.methods) {
    properties.push(
      withJsDoc(
        f.createPropertyAssignment(
          propertyName(name),
          methodImplementation(method),
        ),
        method.brief,
      ),
    );
  }
  for (const [name, child] of node.children) {
    properties.push(
      f.createPropertyAssignment(
        propertyName(name),
        namespaceObject(child, [...path, name]),
      ),
    );
  }
  // `get debugFile() { return this["debug-file"]; }`, and
  // `get "debug-files"() { return this["debug-file"]; }` for a renamed one.
  for (const [alias, name] of [
    ...camelAliases(node, path),
    ...renamedAliases(node, path),
  ]) {
    properties.push(
      f.createGetAccessorDeclaration(
        undefined,
        propertyName(alias),
        [],
        undefined,
        f.createBlock([f.createReturnStatement(access("this", name))], true),
      ),
    );
  }
  return f.createObjectLiteralExpression(properties, true);
}

/**
 * `export function createSDKMethods(invoke: Invoke): SentrySDK { return { ... }; }`
 *
 * The explicit return type makes `tsc` check every generated implementation against the
 * same `SentrySDK` type that is published in the declarations.
 */
function createSdkMethodsFunction(root: NamespaceNode): ts.FunctionDeclaration {
  return withJsDoc(
    f.createFunctionDeclaration(
      [f.createModifier(ts.SyntaxKind.ExportKeyword)],
      undefined,
      "createSDKMethods",
      undefined,
      [
        f.createParameterDeclaration(
          undefined,
          undefined,
          "invoke",
          undefined,
          typeRef("Invoke"),
        ),
      ],
      typeRef(SDK_TYPE_NAME),
      f.createBlock([f.createReturnStatement(namespaceObject(root))], true),
    ),
    "Create the typed SDK method tree. Called by createSentrySDK() with a bound invoker. @internal",
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/** Write `src/sdk.generated.ts` and `src/sdk.generated.d.cts`. */
export async function emit(): Promise<void> {
  const allCommands = discoverCommands(routes as unknown as RouteMap, []);
  logger.info(`Discovered ${allCommands.length} commands`);

  const paramTypes: ts.Statement[] = [];
  const returnTypes: ts.Statement[] = [];
  const deprecatedTypes: ts.Statement[] = [];
  const sdkTree = createNamespaceNode();

  for (const { path, command } of allCommands) {
    const flags = extractSdkFlags(command);
    const streaming = streamingModeOf(command);
    const positional = derivePositional(command);

    const commandReturnTypes = buildReturnTypes(command, buildTypeName(path));
    returnTypes.push(...commandReturnTypes);

    const params = buildParamsType(
      `${buildTypeName(path)}Params`,
      positional,
      flags,
    );
    if (params) {
      paramTypes.push(params);
    }

    const oldPath = oldPathOf(path);
    if (oldPath) {
      const prefix = buildTypeName(path);
      for (const type of [...commandReturnTypes, ...(params ? [params] : [])]) {
        const suffix = type.name.text.slice(prefix.length);
        deprecatedTypes.push(
          deprecatedTypeAlias(buildTypeName(oldPath) + suffix, type.name.text),
        );
      }
    }

    insertMethod(sdkTree, {
      path,
      brief: command.brief || path.join(" "),
      positional,
      flags,
      streamingFlags: flags.filter(
        (flag) => streaming?.flag !== undefined && flag.name === streaming.flag,
      ),
      alwaysStreams: streaming !== undefined && streaming.flag === undefined,
      paramsTypeName: params?.name.text,
      paramsRequired: flags.some((flag) => !flag.optional),
      resultTypeName: commandReturnTypes.at(-1)?.name.text,
    });
  }

  const sdkType = exportedObjectType(SDK_TYPE_NAME, [
    ...namespaceType(sdkTree).members,
  ]);

  /** Sections shared verbatim by the implementation file and the published declarations. */
  const sharedTypes = [
    "// --- Return types (derived from __jsonFields) ---",
    "",
    returnTypes.length > 0
      ? printNodes([buildListEnvelopeType(), ...returnTypes])
      : "// No commands have registered schemas yet.",
    "",
    "// --- Parameter types ---",
    "",
    paramTypes.length > 0
      ? printNodes(paramTypes)
      : "// No commands have parameters.",
    "",
    "// --- Old names of renamed commands' types ---",
    "",
    deprecatedTypes.length > 0
      ? printNodes(deprecatedTypes)
      : "// No renamed commands have types.",
    "",
    "// --- SDK type ---",
    "",
    printNodes([sdkType]),
    "",
  ];

  const header = [
    "// Auto-generated by script/generate-sdk.ts — DO NOT EDIT",
    "// Run `pnpm run generate:sdk` to regenerate.",
    "",
  ];

  const output = [
    ...header,
    'import type { buildInvoker } from "./lib/sdk-invoke.js";',
    'import { positionals } from "./lib/sdk-positionals.js";',
    "",
    ...sharedTypes,
    "// --- SDK factory ---",
    "",
    "/** Invoke function type from sdk-invoke.ts */",
    "type Invoke = ReturnType<typeof buildInvoker>;",
    "",
    printNodes([createSdkMethodsFunction(sdkTree)]),
    "",
  ].join("\n");

  const outPath = "./src/sdk.generated.ts";
  await writeFile(outPath, output);
  logger.success(`Generated ${outPath}`);

  // Standalone type declarations (.d.cts) for the npm bundle: only the shared type
  // exports — no runtime imports or implementations.
  const dtsPath = "./src/sdk.generated.d.cts";
  await writeFile(dtsPath, [...header, ...sharedTypes].join("\n"));
  logger.success(`Generated ${dtsPath}`);
}
