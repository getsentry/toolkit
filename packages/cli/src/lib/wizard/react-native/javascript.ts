/**
 * Add `Sentry.init` to a React Native app's entry file, wrap its root
 * component with `Sentry.wrap`, and set up React Navigation's navigation
 * transactions.
 */

import { clack } from "../utils/clack/prompts.js";
import { reportCliError } from "../../error-reporting.js";
import chalk from "chalk";
import path from "node:path";
import { cwd } from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { findFile } from "../../fs-utils.js";
import { Sentry } from "../telemetry.js";

import { traceStep } from "../telemetry.js";
import {
  makeCodeSnippet,
  showCopyPasteInstructions,
} from "../utils/clack/index.js";
import { RN_SDK_PACKAGE } from "./react-native-wizard.js";
import {
  preserveTrailingNewline,
  safeGetIdentifierName,
} from "../utils/ast-utils.js";
import {
  hasPackageInstalled,
  type PackageDotJson,
} from "../utils/package-json.js";
import { fulfillsVersionRange } from "../utils/semver.js";
import { debug } from "../utils/debug.js";
import {
  DEFAULT_REPLAY_SAMPLE_RATES,
  getOnErrorOnlyComment,
  type ReplaySampleRates,
} from "../utils/replay-sample-rates.js";

import { generateCode, type ProxifiedModule, parseModule } from "magicast";
import recast from "recast";
import type { namedTypes as t } from "ast-types";

const n = recast.types.namedTypes;
const b = recast.types.builders;

/** What `Sentry.init` sets up, from the wizard's answers. */
type SentryInitOptions = {
  dsn: string;
  enableSessionReplay?: boolean | undefined;
  /** Session Replay sample rates for the org's plan */
  replaySampleRates?: ReplaySampleRates | undefined;
  enableFeedbackWidget?: boolean | undefined;
  enableLogs?: boolean | undefined;
  enableTracing?: boolean | undefined;
  /** Adds `profilesSampleRate`; needs `enableTracing` */
  enableProfiling?: boolean | undefined;
  /** Adds `Sentry.reactNavigationIntegration()` to `integrations` */
  enableReactNavigation?: boolean | undefined;
};

/** What {@link addSentryInit} needs to set up React Navigation. */
export type ReactNavigationOptions = {
  /** The installed `@sentry/react-native` version, if the wizard detected it */
  sdkVersion: string | undefined;
};

/**
 * Adds `Sentry.init` to the App file. With `reactNavigation`, it also adds
 * React Navigation's integration and, when it safely can, swaps the App
 * file's `NavigationContainer` for `Sentry.NavigationContainer`; otherwise it
 * says the container still needs registering. An App file that already
 * includes Sentry stays as it is, so the container is never swapped without
 * the integration.
 */
export async function addSentryInit(
  options: SentryInitOptions,
  reactNavigation?: ReactNavigationOptions,
) {
  const initOptions = { ...options, enableReactNavigation: !!reactNavigation };
  const jsPath = await getMainAppFilePath();
  Sentry.setTag("app-js-file-status", jsPath ? "found" : "not-found");
  if (!jsPath) {
    clack.log.warn(
      `Could not find main App file. Place the following code snippet close to the Apps Root component.`,
    );
    await showCopyPasteInstructions({
      filename: "App.js or _layout.tsx",
      codeSnippet: getSentryInitColoredCodeSnippet(initOptions),
      hint: "This ensures the Sentry SDK is ready to capture errors.",
    });
    if (reactNavigation) {
      logRegisterNavigationContainer(false);
    }
    return;
  }
  const jsRelativePath = path.relative(cwd(), jsPath);

  const js = readFileSync(jsPath, "utf-8");
  const includesSentry = doesJsCodeIncludeSdkSentryImport(js, {
    sdkPackageName: RN_SDK_PACKAGE,
  });
  if (includesSentry) {
    Sentry.setTag("app-js-file-status", "already-includes-sentry");
    clack.log.warn(
      `${chalk.cyan(
        jsRelativePath,
      )} already includes Sentry. We won't add it again.`,
    );
    return;
  }

  const withInit = addSentryInitWithSdkImport(js, initOptions);
  if (withInit === js) {
    Sentry.setTag("app-js-file-status", "no-import-found");
    clack.log.warn(
      `Could not find an import in ${chalk.cyan(jsRelativePath)}. Place the following code snippet close to the Apps Root component.`,
    );
    await showCopyPasteInstructions({
      filename: jsRelativePath,
      codeSnippet: getSentryInitColoredCodeSnippet(initOptions),
      hint: "This ensures the Sentry SDK is ready to capture errors.",
    });
    if (reactNavigation) {
      logRegisterNavigationContainer(false);
    }
    return;
  }

  const swapped =
    reactNavigation &&
    traceStep("swap-navigation-container", () =>
      swapNavigationContainer(withInit, {
        isTypeScript: TYPESCRIPT_EXTENSIONS.has(path.extname(jsPath)),
        sdkVersion: reactNavigation.sdkVersion,
      }),
    );
  if (reactNavigation) {
    Sentry.setTag(
      "react-navigation-container",
      swapped ? "swapped" : "not-swapped",
    );
  }

  const written = traceStep("add-sentry-init", () => {
    try {
      writeFileSync(jsPath, swapped ?? withInit, "utf-8");
      clack.log.success(
        `Added ${chalk.cyan("Sentry.init")} to ${chalk.cyan(jsRelativePath)}.`,
      );
      return true;
    } catch (error) {
      clack.log.error(`Error while writing ${jsPath}`);
      reportCliError(new Error("Error while writing app.js"));
      return false;
    }
  });
  if (!written) {
    return;
  }

  Sentry.setTag("app-js-file-status", "added-sentry-init");
  if (swapped) {
    clack.log.success(
      `Replaced ${chalk.cyan("NavigationContainer")} with ${chalk.cyan("Sentry.NavigationContainer")} in ${chalk.cyan(jsRelativePath)}.`,
    );
  } else if (reactNavigation) {
    logRegisterNavigationContainer(true);
  }
  clack.log.success(
    chalk.green(`${chalk.cyan(jsRelativePath)} changes saved.`),
  );
}

/**
 * Says the navigation container still has to be registered with Sentry.
 * When the wizard didn't write `Sentry.init`, the snippet it printed already
 * has the integration, so the message doesn't claim it was added.
 */
function logRegisterNavigationContainer(addedIntegration: boolean): void {
  const register = `the navigation container still has to be registered with Sentry for navigation transactions to be recorded. See ${chalk.cyan(REACT_NAVIGATION_DOCS_URL)}`;
  clack.log.warn(
    addedIntegration
      ? `The wizard added ${chalk.cyan("Sentry.reactNavigationIntegration()")}, but ${register}`
      : `For React Navigation, ${register}`,
  );
}

export function addSentryInitWithSdkImport(
  js: string,
  options: SentryInitOptions,
): string {
  return js.replace(
    // The last import statement: one ending in `;`, or a line-start import
    // whose module specifier ends the line (no semicolon).
    /^([^]*)(import\s+[^;]*?;$|^import\s(?:[^;]*?\sfrom\s*)?['"][^'"\n]+['"][ \t]*$)/m,
    (match: string) => `${match}
${getSentryInitPlainTextSnippet(options)}`,
  );
}

export function doesJsCodeIncludeSdkSentryImport(
  js: string,
  { sdkPackageName }: { sdkPackageName: string },
): boolean {
  return !!js.match(sdkPackageName);
}

export function getSentryInitColoredCodeSnippet(options: SentryInitOptions) {
  return makeCodeSnippet(true, (_unchanged, plus, _minus) => {
    return plus(getSentryInitPlainTextSnippet(options));
  });
}

export function getSentryInitPlainTextSnippet({
  dsn,
  enableSessionReplay = false,
  replaySampleRates = DEFAULT_REPLAY_SAMPLE_RATES,
  enableFeedbackWidget = false,
  enableLogs = false,
  enableTracing = false,
  enableProfiling = false,
  enableReactNavigation = false,
}: SentryInitOptions) {
  const { sessionSampleRate, onErrorSampleRate } = replaySampleRates;
  const sessionComment =
    sessionSampleRate === 0
      ? getOnErrorOnlyComment("  ")
      : `  // Define how likely Replay events are sampled.
  // This sets the sample rate to be ${Math.round(sessionSampleRate * 100)}%. You may want this to be 100% while
  // in development and sample at a lower rate in production`;
  return `import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: '${dsn}',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,
${
  enableTracing
    ? `
  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: 1.0,
${
  enableProfiling
    ? `
  // Profiles a share of sampled traces. Adjust this value in production.
  profilesSampleRate: 1.0,
`
    : ""
}`
    : ""
}
  // Enable Logs
  enableLogs: ${enableLogs ? "true" : "false"},
${
  enableSessionReplay
    ? `
${sessionComment}
  replaysSessionSampleRate: ${sessionSampleRate},

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: ${onErrorSampleRate},
`
    : ""
}${getSentryIntegrationsPlainTextSnippet(
    enableSessionReplay,
    enableFeedbackWidget,
    enableReactNavigation,
  )}
  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});`;
}

export function getSentryIntegrationsPlainTextSnippet(
  enableSessionReplay = false,
  enableFeedbackWidget = false,
  enableReactNavigation = false,
) {
  const integrations = [
    ...(enableSessionReplay ? ["Sentry.mobileReplayIntegration()"] : []),
    ...(enableFeedbackWidget ? ["Sentry.feedbackIntegration()"] : []),
    ...(enableReactNavigation ? ["Sentry.reactNavigationIntegration()"] : []),
  ];
  if (integrations.length === 0) {
    return "";
  }
  return `  integrations: [${integrations.join(", ")}],
`;
}

/** The root component's file: `App` (bare React Native) or `_layout` (Expo Router). */
const APP_FILE_NAMES = ["App", "_layout"];
const APP_FILE_EXTENSIONS = [".js", ".jsx", ".ts", ".tsx", ".cjs", ".mjs"];

/**
 * Where to look for {@link APP_FILE_NAMES}, in order: the first directory
 * with a match wins. `src/app` is where the Expo SDK 58 template puts its
 * layout.
 */
const APP_FILE_DIRS = [".", "src", "app", "src/app"];

/**
 * The app's root component file, relative to the working directory, or
 * `undefined` when there is none.
 */
export function getMainAppFilePath(): Promise<string | undefined> {
  return traceStep("find-app-js-file", async () => {
    for (const dir of APP_FILE_DIRS) {
      for (const name of APP_FILE_NAMES) {
        // oxlint-disable-next-line no-await-in-loop -- checks candidates in priority order and stops at the first match
        const match = await findFile(path.join(dir, name), APP_FILE_EXTENSIONS);
        if (match) {
          return match;
        }
      }
    }
    return undefined;
  });
}

/**
 * This step should be executed after `addSentryInit`
 */
export async function wrapRootComponent() {
  const showInstructions = () =>
    showCopyPasteInstructions({
      filename: "App.js or _layout.tsx",
      codeSnippet: getSentryWrapColoredCodeSnippet(),
    });

  const jsPath = await getMainAppFilePath();
  Sentry.setTag("app-js-file-status", jsPath ? "found" : "not-found");
  if (!jsPath) {
    clack.log.warn(
      `Could not find main App file. Please wrap your App's Root component.`,
    );
    await showInstructions();
    return;
  }

  const jsRelativePath = path.relative(cwd(), jsPath);

  const js = readFileSync(jsPath, "utf-8");

  const mod = parseModule(js);
  const result = checkAndWrapRootComponent(mod);

  if (result === SentryWrapResult.AlreadyWrapped) {
    Sentry.setTag("app-js-file-status", "already-includes-sentry-wrap");
    clack.log.warn(
      `${chalk.cyan(
        jsRelativePath,
      )} already includes Sentry.wrap. We won't add it again.`,
    );
    return;
  }

  if (result === SentryWrapResult.NotFound) {
    clack.log.warn(
      `Could not find your App's Root component. Please wrap your App's Root component manually.`,
    );
    await showInstructions();
    return;
  }

  const written = traceStep("add-sentry-wrap", () => {
    try {
      const code = preserveTrailingNewline(js, generateCode(mod.$ast).code);
      writeFileSync(jsPath, code, "utf-8");
      clack.log.success(
        `Added ${chalk.cyan("Sentry.wrap")} to ${chalk.cyan(jsRelativePath)}.`,
      );
      return true;
    } catch (error) {
      clack.log.error(`Error while writing ${jsPath}`);
      reportCliError(new Error("Error while writing app.js"));
      return false;
    }
  });
  if (!written) {
    return;
  }

  Sentry.setTag("app-js-file-status", "added-sentry-wrap");
  clack.log.success(
    chalk.green(`${chalk.cyan(jsRelativePath)} changes saved.`),
  );
}

/** The outcome of {@link checkAndWrapRootComponent}. */
export const SentryWrapResult = {
  NotFound: "RootComponentNotFound",
  AlreadyWrapped: "AlreadyWrapped",
  Success: "Success",
} as const;

/** One of the {@link SentryWrapResult} values. */
export type SentryWrapResult =
  (typeof SentryWrapResult)[keyof typeof SentryWrapResult];

export function checkAndWrapRootComponent(
  mod: ProxifiedModule,
): SentryWrapResult {
  if (doesContainSentryWrap(mod.$ast as t.Program)) {
    return SentryWrapResult.AlreadyWrapped;
  }

  const defaultExport = getDefaultExport(mod.$ast as t.Program);
  if (!defaultExport) {
    return SentryWrapResult.NotFound;
  }

  const wrappedConfig = wrapWithSentry(defaultExport);

  const replacedDefaultExport = replaceDefaultExport(
    mod.$ast as t.Program,
    wrappedConfig,
  );

  if (!replacedDefaultExport) {
    return SentryWrapResult.NotFound;
  }

  return SentryWrapResult.Success;
}

export function getDefaultExport(
  program: t.Program,
):
  | t.Identifier
  | t.CallExpression
  | t.ObjectExpression
  | t.FunctionDeclaration
  | t.ArrowFunctionExpression
  | t.ClassDeclaration
  | undefined {
  for (const node of program.body) {
    if (
      n.ExportDefaultDeclaration.check(node) &&
      (n.Identifier.check(node.declaration) ||
        n.CallExpression.check(node.declaration) ||
        n.ObjectExpression.check(node.declaration) ||
        n.FunctionDeclaration.check(node.declaration) ||
        n.ArrowFunctionExpression.check(node.declaration) ||
        n.ClassDeclaration.check(node.declaration))
    ) {
      Sentry.setTag("app-js-file-status", "default-export");
      return node.declaration;
    }
  }

  Sentry.setTag("app-js-file-status", "default-export-not-found");
  return undefined;
}

export function wrapWithSentry(
  configObj:
    | t.Identifier
    | t.CallExpression
    | t.ObjectExpression
    | t.FunctionDeclaration
    | t.ArrowFunctionExpression
    | t.ClassDeclaration,
): t.CallExpression {
  if (n.FunctionDeclaration.check(configObj)) {
    return b.callExpression(
      b.memberExpression(b.identifier("Sentry"), b.identifier("wrap")),
      [
        b.functionExpression.from({
          id: configObj.id ?? null,
          params: configObj.params,
          body: configObj.body,
          generator: configObj.generator ?? false,
          async: configObj.async ?? false,
        }),
      ],
    );
  }

  if (n.ArrowFunctionExpression.check(configObj)) {
    return b.callExpression(
      b.memberExpression(b.identifier("Sentry"), b.identifier("wrap")),
      [configObj],
    );
  }

  if (n.ClassDeclaration.check(configObj)) {
    return b.callExpression(
      b.memberExpression(b.identifier("Sentry"), b.identifier("wrap")),
      [
        b.classExpression.from({
          id: configObj.id ?? null,
          superClass: configObj.superClass ?? null,
          body: configObj.body,
          decorators: configObj.decorators ?? null,
        }),
      ],
    );
  }

  return b.callExpression(
    b.memberExpression(b.identifier("Sentry"), b.identifier("wrap")),
    [configObj],
  );
}

export function replaceDefaultExport(
  program: t.Program,
  wrappedDefaultExport: t.CallExpression,
): boolean {
  for (const node of program.body) {
    if (n.ExportDefaultDeclaration.check(node)) {
      node.declaration = wrappedDefaultExport;
      return true;
    }
  }
  return false;
}

export function doesContainSentryWrap(program: t.Program): boolean {
  for (const node of program.body) {
    if (n.ExportDefaultDeclaration.check(node)) {
      const declaration = node.declaration;
      if (n.CallExpression.check(declaration)) {
        const callExpr = declaration;
        if (n.MemberExpression.check(callExpr.callee)) {
          const callee = callExpr.callee;
          if (
            n.Identifier.check(callee.object) &&
            callee.object.name === "Sentry" &&
            n.Identifier.check(callee.property) &&
            callee.property.name === "wrap"
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function getSentryWrapColoredCodeSnippet() {
  return makeCodeSnippet(true, (_unchanged, plus, _minus) => {
    return plus(`import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(App);`);
  });
}

/** React Navigation's package, which exports `NavigationContainer`. */
const REACT_NAVIGATION_PACKAGE = "@react-navigation/native";

/**
 * First `@sentry/react-native` version that exports
 * `Sentry.NavigationContainer` (getsentry/sentry-react-native#6199).
 */
const RN_SDK_NAVIGATION_CONTAINER_MIN_VERSION = "8.13.0";

const REACT_NAVIGATION_DOCS_URL =
  "https://docs.sentry.io/platforms/react-native/tracing/instrumentation/react-navigation/";

/** Extensions of App files that `tsc` checks. */
const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

/**
 * Whether the wizard sets up React Navigation: Tracing is on, and the app
 * uses React Navigation without Expo Router. With Tracing on, the SDK adds
 * `expoRouterIntegration()` by default, so Expo Router apps need nothing.
 */
export function shouldSetUpReactNavigation(
  enableTracing: boolean,
  packageJson: PackageDotJson,
): boolean {
  return (
    enableTracing &&
    hasPackageInstalled(REACT_NAVIGATION_PACKAGE, packageJson) &&
    !hasPackageInstalled("expo-router", packageJson)
  );
}

/**
 * Local names of `NavigationContainer` imported from
 * {@link REACT_NAVIGATION_PACKAGE}, such as an alias.
 */
function findNavigationContainerImports(program: t.Program): Set<string> {
  const names = new Set<string>();
  for (const node of program.body) {
    if (
      !n.ImportDeclaration.check(node) ||
      node.source.value !== REACT_NAVIGATION_PACKAGE ||
      node.importKind === "type"
    ) {
      continue;
    }
    for (const specifier of node.specifiers ?? []) {
      // Babel sets `importKind` on `import { type X }`; ast-types lacks it.
      if (
        !n.ImportSpecifier.check(specifier) ||
        ("importKind" in specifier && specifier.importKind === "type")
      ) {
        continue;
      }
      const local = importLocalName(specifier);
      if (
        safeGetIdentifierName(specifier.imported) === "NavigationContainer" &&
        local
      ) {
        names.add(local);
      }
    }
  }
  return names;
}

/** The name an import specifier binds: its alias, or the imported name. */
function importLocalName(specifier: t.ImportSpecifier): string | null {
  return (
    safeGetIdentifierName(specifier.local) ??
    safeGetIdentifierName(specifier.imported)
  );
}

/** The JSX elements that render one of `names`. */
function findNavigationContainers(
  program: t.Program,
  names: Set<string>,
): t.JSXElement[] {
  const elements: t.JSXElement[] = [];
  recast.visit(program, {
    visitJSXElement(elementPath) {
      const name = elementPath.node.openingElement.name;
      if (n.JSXIdentifier.check(name) && names.has(name.name)) {
        elements.push(elementPath.node);
      }
      this.traverse(elementPath);
    },
  });
  return elements;
}

/**
 * Whether a JSX attribute's value passes a function whose parameters take
 * their types from the prop, such as `onStateChange={(state) => …}`, directly
 * or in an object or array literal. Functions inside other functions take
 * their types from elsewhere, so they don't count.
 */
function hasUntypedCallback(node: unknown): boolean {
  if (n.JSXExpressionContainer.check(node)) {
    return hasUntypedCallback(node.expression);
  }
  if (
    n.ArrowFunctionExpression.check(node) ||
    n.FunctionExpression.check(node)
  ) {
    return node.params.some((param) => !hasTypeAnnotation(param));
  }
  if (n.ObjectExpression.check(node)) {
    return node.properties.some((property) =>
      n.ObjectMethod.check(property)
        ? property.params.some((param) => !hasTypeAnnotation(param))
        : (n.ObjectProperty.check(property) || n.Property.check(property)) &&
          hasUntypedCallback(property.value),
    );
  }
  if (n.ArrayExpression.check(node)) {
    return node.elements.some(hasUntypedCallback);
  }
  if (n.ConditionalExpression.check(node)) {
    return (
      hasUntypedCallback(node.consequent) || hasUntypedCallback(node.alternate)
    );
  }
  if (n.LogicalExpression.check(node)) {
    return hasUntypedCallback(node.left) || hasUntypedCallback(node.right);
  }
  return false;
}

/** Whether a function parameter has a type, or a default value to infer one from. */
function hasTypeAnnotation(param: unknown): boolean {
  if (n.AssignmentPattern.check(param)) {
    return true;
  }
  return (
    typeof param === "object" &&
    param !== null &&
    "typeAnnotation" in param &&
    !!param.typeAnnotation
  );
}

/**
 * Replaces the one `NavigationContainer` from {@link REACT_NAVIGATION_PACKAGE}
 * in `js` with `Sentry.NavigationContainer`, keeping its props and children,
 * and removes its import when nothing else uses it. Returns `undefined`, and
 * changes nothing, when the swap isn't safe: an SDK without
 * `Sentry.NavigationContainer` or of unknown version, source that doesn't
 * parse, not exactly one container, or (in TypeScript) a callback the swap
 * would leave without parameter types.
 */
export function swapNavigationContainer(
  js: string,
  {
    isTypeScript,
    sdkVersion,
  }: { isTypeScript: boolean; sdkVersion: string | undefined },
): string | undefined {
  const hasSentryContainer =
    !!sdkVersion &&
    fulfillsVersionRange({
      version: sdkVersion,
      acceptableVersions: `>=${RN_SDK_NAVIGATION_CONTAINER_MIN_VERSION}`,
      canBeLatest: true,
    });
  if (!hasSentryContainer) {
    return undefined;
  }

  let mod: ProxifiedModule;
  try {
    mod = parseModule(js);
  } catch (error) {
    debug(error);
    return undefined;
  }
  const program = mod.$ast as t.Program;
  const containers = findNavigationContainers(
    program,
    findNavigationContainerImports(program),
  );
  const [container] = containers;
  if (!container || containers.length > 1) {
    return undefined;
  }

  // `Sentry.NavigationContainer`'s props type omits `ref` from a type with an
  // index signature, which leaves only the index signature: every prop is
  // `unknown`. Callbacks that relied on React Navigation's types for their
  // parameters then fail `noImplicitAny`.
  if (
    isTypeScript &&
    container.openingElement.attributes?.some(
      (attribute) =>
        n.JSXAttribute.check(attribute) && hasUntypedCallback(attribute.value),
    )
  ) {
    return undefined;
  }

  const localName = (container.openingElement.name as t.JSXIdentifier).name;
  const sentryContainer = () =>
    b.jsxMemberExpression(
      b.jsxIdentifier("Sentry"),
      b.jsxIdentifier("NavigationContainer"),
    );
  container.openingElement.name = sentryContainer();
  if (container.closingElement) {
    container.closingElement.name = sentryContainer();
  }

  if (!isReferenced(program, localName)) {
    removeNavigationContainerImport(program, localName);
  }
  return preserveTrailingNewline(js, generateCode(mod.$ast).code);
}

/**
 * Whether `name` appears anywhere in `program` other than its import, a
 * property name, or a member access.
 */
function isReferenced(program: t.Program, name: string): boolean {
  let referenced = false;
  recast.visit(program, {
    visitImportDeclaration() {
      return false;
    },
    visitIdentifier(identifierPath) {
      const parent: unknown = identifierPath.parent?.node;
      const isPropertyName =
        ((n.MemberExpression.check(parent) ||
          n.OptionalMemberExpression.check(parent)) &&
          parent.property === identifierPath.node &&
          !parent.computed) ||
        ((n.ObjectProperty.check(parent) || n.Property.check(parent)) &&
          parent.key === identifierPath.node &&
          !parent.computed &&
          !parent.shorthand) ||
        (n.TSQualifiedName.check(parent) &&
          parent.right === identifierPath.node);
      if (identifierPath.node.name === name && !isPropertyName) {
        referenced = true;
        return false;
      }
      this.traverse(identifierPath);
      return undefined;
    },
    visitJSXIdentifier(identifierPath) {
      const parent: unknown = identifierPath.parent?.node;
      const isPropertyName =
        (n.JSXMemberExpression.check(parent) &&
          parent.property === identifierPath.node) ||
        n.JSXAttribute.check(parent);
      if (identifierPath.node.name === name && !isPropertyName) {
        referenced = true;
        return false;
      }
      this.traverse(identifierPath);
      return undefined;
    },
  });
  return referenced;
}

/**
 * Removes `localName` from the {@link REACT_NAVIGATION_PACKAGE} import, and the
 * import itself when that leaves it empty.
 */
function removeNavigationContainerImport(
  program: t.Program,
  localName: string,
): void {
  program.body = program.body.filter((node) => {
    if (
      !n.ImportDeclaration.check(node) ||
      node.source.value !== REACT_NAVIGATION_PACKAGE
    ) {
      return true;
    }
    const specifiers = node.specifiers ?? [];
    const kept = specifiers.filter(
      (specifier) =>
        !(
          n.ImportSpecifier.check(specifier) &&
          safeGetIdentifierName(specifier.imported) === "NavigationContainer" &&
          importLocalName(specifier) === localName
        ),
    );
    if (kept.length === specifiers.length) {
      return true;
    }
    node.specifiers = kept;
    return kept.length > 0;
  });
}
