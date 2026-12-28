import { matchOperation, operations } from "@sentry/api/operations";

/**
 * Oxlint rules that span workspace packages. Rules for one package's own
 * conventions stay with that package, such as the CLI's in
 * packages/cli/lint-rules/cli-oxlint-plugin.js.
 */
const name = "toolkit";

const TEST_FILE_RE = /\.test\.tsx?$/;

const isSourceFile = (filename) => !TEST_FILE_RE.test(filename);
const isTestFile = (filename) => TEST_FILE_RE.test(filename);

/**
 * `packages` lists the workspace directories a rule may run in, and `accepts`
 * picks the files in them.
 */
function rule(message, visitors, packages, accepts = isSourceFile) {
  return {
    meta: { type: "problem", docs: { description: message }, schema: [] },
    create(context) {
      const filename = context.filename.replaceAll("\\", "/");
      if (!packages.some((dir) => filename.includes(dir)) || !accepts(filename))
        return {};
      return visitors(filename, (node, override = message) =>
        context.report({ node, message: override }),
      );
    },
  };
}

const FUNCTION_TYPES = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

/**
 * Calls `visit` on `node` and its descendants. `enterFunctions: false` skips
 * nested functions.
 */
function walk(node, visit, enterFunctions = true) {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (
        child &&
        typeof child.type === "string" &&
        (enterFunctions || !FUNCTION_TYPES.has(child.type))
      )
        walk(child, visit, enterFunctions);
    }
  }
}

function containsIdentifier(node, identifier) {
  let found = false;
  walk(node, (n) => {
    if (n.type === "Identifier" && n.name === identifier) found = true;
  });
  return found;
}

function isNew(node, className) {
  return node.type === "NewExpression" && node.callee.name === className;
}

function isSdkClientCall(node) {
  return (
    node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    node.callee.property.name === "sdkClient"
  );
}

/** The path an `apiPath` template builds, with a placeholder per value. */
function apiPathOf(node) {
  return node.quasi.quasis
    .map((quasi) => quasi.value.cooked)
    .join("x")
    .split("?")[0];
}

function enclosingFunction(node) {
  let current = node.parent;
  while (current && !FUNCTION_TYPES.has(current.type)) current = current.parent;
  return current;
}

/**
 * The HTTP method of the request that sends an `apiPath` template: the
 * `method` of the request's init object, else the first one in the enclosing
 * function (for a path held in a variable), else GET. Undefined when the
 * method is computed, such as `id ? "PUT" : "POST"`.
 */
function requestMethod(node) {
  const scope =
    node.parent.type === "CallExpression"
      ? node.parent
      : enclosingFunction(node);
  let property;
  walk(scope, (n) => {
    if (
      !property &&
      n.type === "Property" &&
      (n.key.name ?? n.key.value) === "method"
    )
      property = n;
  });
  if (!property) return "GET";
  const { value } = property;
  return value.type === "Literal" && typeof value.value === "string"
    ? value.value.toUpperCase()
    : undefined;
}

/**
 * The generated operation an `apiPath` template is for. A template passed to
 * `this.sdkClient()` belongs to the operation function that receives the
 * client; any other template belongs to the operation matching its method
 * and path.
 */
function operationOf(node) {
  if (isSdkClientCall(node.parent)) {
    const options = node.parent.parent?.parent;
    const callee = options?.parent?.callee;
    return callee?.type === "Identifier"
      ? operations.find(({ functionName }) => functionName === callee.name)
      : undefined;
  }
  const method = requestMethod(node);
  return method && matchOperation(method, apiPathOf(node))?.operation;
}

/** The class method or top-level function an `apiPath` template is in. */
function ownerName(node) {
  let owner = null;
  for (let current = node.parent; current; current = current.parent) {
    if (
      current.type === "MethodDefinition" ||
      current.type === "PropertyDefinition"
    )
      return current.key.name;
    if (current.type === "FunctionDeclaration") owner = current.id?.name;
    if (
      current.type === "VariableDeclarator" &&
      FUNCTION_TYPES.has(current.init?.type)
    )
      owner = current.id.name;
  }
  return owner;
}

function isApiPath(node) {
  return node.tag.type === "Identifier" && node.tag.name === "apiPath";
}

/** The function of a `defineTool({ handler })` call. */
function toolHandler(node) {
  const handler = node.value;
  return (node.key.name ?? node.key.value) === "handler" &&
    FUNCTION_TYPES.has(handler?.type) &&
    node.parent.type === "ObjectExpression" &&
    node.parent.parent.type === "CallExpression" &&
    node.parent.parent.callee.name === "defineTool"
    ? handler
    : null;
}

const FAKE_CLOCK_RE =
  /^(?:advanceTimers(?:ByTime|ToNextTimer)|runOnlyPendingTimers)(?:Async)?$/;

/** Whether `node` is a `vi.` call that moves the fake clock. */
function movesFakeClock(node) {
  return (
    node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    node.callee.object.name === "vi" &&
    FAKE_CLOCK_RE.test(node.callee.property.name)
  );
}

/** Whether a loop only counts: `for (let i = 0; i < 10; i++)`. */
function isCountedLoop(node) {
  return node.type === "ForStatement" && node.test?.type === "BinaryExpression";
}

const MCP_CORE = ["/packages/mcp-core/src/"];
const MCP_API_CLIENT = ["/packages/mcp-core/src/api-client/"];
const MCP_TOOLS = ["/packages/mcp-core/src/tools/"];

const rules = {
  "no-fake-clock-race": rule(
    "This loop moves the fake clock until something happens, but real work such as file access and imports doesn't follow that clock, so the test fails on a busy machine. Wait in real time until the code sets its timer (`vi.waitFor` on what it shows by then), then move the clock once by a known time. If both must move together, also await real time in the loop.",
    (_file, report) => {
      const check = (node) => {
        if (isCountedLoop(node)) return;
        let moves = false;
        let waits = false;
        walk(
          node.body,
          (n) => {
            if (movesFakeClock(n)) moves = true;
            else if (
              n.type === "AwaitExpression" &&
              !movesFakeClock(n.argument)
            )
              waits = true;
          },
          false,
        );
        if (moves && !waits) report(node);
      };
      return {
        ForStatement: check,
        WhileStatement: check,
        DoWhileStatement: check,
      };
    },
    ["/packages/", "/apps/"],
    isTestFile,
  ),
  "no-manual-pagination": rule(
    "Use the shared pagination helpers instead of a limit-bounded cursor loop: paginate() or fetchAllPages() from infrastructure.js in the CLI; paginate() from @sentry/api/client or fetchEveryPage() from api-client/pagination.ts in mcp-core.",
    (file, report) => {
      if (file.endsWith("/lib/api/infrastructure.ts")) return {};
      // A loop that follows cursors and also counts toward a limit is
      // re-deriving per_page and cursor-after-trim rules that paginate() owns.
      const check = (node) => {
        const followsCursors =
          containsIdentifier(node, "MAX_PAGINATION_PAGES") ||
          containsIdentifier(node, "nextCursor");
        if (followsCursors && containsIdentifier(node, "limit")) report(node);
      };
      return {
        ForStatement: check,
        WhileStatement: check,
        DoWhileStatement: check,
      };
    },
    ["/packages/cli/src/", "/packages/mcp-core/src/"],
  ),
  "use-generated-operation": rule(
    "Call the generated @sentry/api operation through this.sdkClient() instead of building this GET by hand (docs/contributing/api-patterns.md).",
    (_file, report) => ({
      TaggedTemplateExpression(node) {
        if (!isApiPath(node) || isSdkClientCall(node.parent)) return;
        if (requestMethod(node) !== "GET") return;
        const operation = matchOperation("GET", apiPathOf(node))?.operation;
        if (operation)
          report(
            node,
            `GET ${operation.path} has the generated \`${operation.functionName}\` operation. Call it through this.sdkClient() instead of building the request by hand (docs/contributing/api-patterns.md).`,
          );
      },
    }),
    MCP_CORE,
  ),
  "one-wrapper-per-operation": rule(
    "Reuse the existing api-client method for this Sentry operation instead of wrapping it again.",
    (_file, report) => {
      const owners = new Map();
      return {
        TaggedTemplateExpression(node) {
          if (!isApiPath(node)) return;
          const operation = operationOf(node);
          const owner = ownerName(node);
          if (!operation || !owner) return;
          const key = `${operation.method} ${operation.path}`;
          const first = owners.get(key);
          if (!first) owners.set(key, owner);
          else if (first !== owner)
            report(
              node,
              `\`${first}\` already wraps ${key}. Reuse it instead of wrapping the operation again in \`${owner}\`.`,
            );
        },
      };
    },
    MCP_API_CLIENT,
  ),
  "no-user-input-error-in-api-client": rule(
    "Validate tool input in the tool's inputSchema, not in the api-client. Sentry's 400s already reach the agent as UserInputError.",
    (_file, report) => ({
      NewExpression(node) {
        if (isNew(node, "UserInputError")) report(node);
      },
    }),
    MCP_API_CLIENT,
  ),
  "no-handler-input-checks": rule(
    "This UserInputError comes before the handler's first await, so it checks input alone. Drop it when Sentry validates the same rule, since its 400s reach the agent as UserInputError. Otherwise move it to inputSchema, or validateRawInput for a rule across fields, or suppress it with the reason it stays.",
    (_file, report) => ({
      Property(node) {
        const handler = toolHandler(node);
        if (!handler) return;
        let firstAwait = Infinity;
        const throws = [];
        walk(
          handler.body,
          (n) => {
            if (
              n.type === "AwaitExpression" ||
              (n.type === "ForOfStatement" && n.await)
            )
              firstAwait = Math.min(firstAwait, n.range[0]);
            if (
              n.type === "ThrowStatement" &&
              n.argument &&
              isNew(n.argument, "UserInputError")
            )
              throws.push(n);
          },
          false,
        );
        for (const thrown of throws)
          if (thrown.range[0] < firstAwait) report(thrown);
      },
    }),
    MCP_TOOLS,
  ),
  "no-not-found-rewrap-in-tools": rule(
    "Reword Sentry's 404 in the api-client method that calls the endpoint, so one layer owns the message.",
    (_file, report) => ({
      NewExpression(node) {
        if (isNew(node, "ApiNotFoundError")) report(node);
      },
    }),
    MCP_TOOLS,
  ),
};

export default { meta: { name }, rules };
