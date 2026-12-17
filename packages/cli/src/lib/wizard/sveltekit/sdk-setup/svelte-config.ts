/**
 * Reads `svelte.config.js` (or `svelte.config.ts`) and turns on SvelteKit's
 * native tracing and instrumentation in it.
 */

import { formatError } from "../../../errors.js";
import { reportCliError } from "../../../error-reporting.js";
import { promises } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import chalk from "chalk";
import recast from "recast";
import type { namedTypes as t } from "ast-types";

import { clack } from "../../utils/clack/prompts.js";
import {
  makeCodeSnippet,
  showCopyPasteInstructions,
} from "../../utils/clack/index.js";
import { generateCode, parseModule, type ProxifiedModule } from "magicast";
import { debug } from "../../utils/debug.js";
import { findFile } from "../../../fs-utils.js";
import { Sentry } from "../../telemetry.js";

const SVELTE_CONFIG_FILE = "svelte.config.js";

/**
 * The project's Svelte config file. SvelteKit 2 reads `svelte.config.js`, or
 * `svelte.config.ts` from 2.23 on.
 */
function findSvelteConfig(): Promise<string | undefined> {
  return findFile(path.join(process.cwd(), "svelte.config"), [".js", ".ts"]);
}

const b = recast.types.builders;

export type PartialBackwardsForwardsCompatibleSvelteConfig = {
  kit?: {
    adapter?: {
      name?: string;
      supports?: {
        instrumentation?: () => boolean;
      };
    };
    files?: {
      hooks?: {
        client?: string;
        server?: string;
      };
      routes?: string;
    };
    experimental?: {
      tracing?: {
        server?: boolean;
      };
      instrumentation?: {
        server?: boolean;
      };
    };
  };
};

export async function loadSvelteConfig(): Promise<PartialBackwardsForwardsCompatibleSvelteConfig> {
  const configFilePath = await findSvelteConfig();

  try {
    if (!configFilePath) {
      return {};
    }

    const configUrl = pathToFileURL(configFilePath).href;
    const svelteConfigModule = (await import(configUrl)) as {
      default?: PartialBackwardsForwardsCompatibleSvelteConfig;
    };

    return svelteConfigModule.default ?? {};
  } catch (e: unknown) {
    clack.log.error(`Couldn't load ${chalk.cyan(
      path.basename(configFilePath ?? SVELTE_CONFIG_FILE),
    )}.
Are you running this wizard from the root of your SvelteKit project?`);
    clack.log.info(chalk.dim(formatError(e)));

    return {};
  }
}

/**
 * Whether the configured adapter runs `instrumentation.server` files. Mirrors
 * the check SvelteKit runs during `vite build`, which fails when the adapter
 * does not report support. `adapter-auto` throws here when it can't detect the
 * deployment target, so a throw counts as unsupported. Without an adapter the
 * build does not check, so that counts as supported.
 */
export function adapterSupportsInstrumentation(
  svelteConfig: PartialBackwardsForwardsCompatibleSvelteConfig,
): boolean {
  const adapter = svelteConfig.kit?.adapter;

  if (!adapter) {
    return true;
  }

  try {
    return adapter.supports?.instrumentation?.() === true;
  } catch (e) {
    debug("Adapter does not support instrumentation:", e);
    return false;
  }
}

/**
 * Turns on SvelteKit's server instrumentation, and server tracing when
 * `enableTracing` is set, in the project's Svelte config.
 *
 * @param kitMajor - Major version of `@sveltejs/kit`. SvelteKit 3 has no
 *   Svelte config file and loads `instrumentation.server` on its own; tracing
 *   moved to the `sveltekit()` Vite plugin.
 */
export async function enableTracingAndInstrumentation(
  originalSvelteConfig: PartialBackwardsForwardsCompatibleSvelteConfig,
  enableTracing: boolean,
  kitMajor?: number,
) {
  if (kitMajor !== undefined && kitMajor >= 3) {
    Sentry.setTag("svelte-config", "kit-3");
    clack.log.info(
      `SvelteKit 3 loads ${chalk.cyan("src/instrumentation.server")} on its own.`,
    );
    if (enableTracing) {
      await showViteTracingSnippet();
    }
    return;
  }

  const experimental = originalSvelteConfig.kit?.experimental;
  const hasTracingEnabled = experimental?.tracing?.server === true;
  const hasInstrumentationEnabled =
    experimental?.instrumentation?.server === true;

  if (hasInstrumentationEnabled && (hasTracingEnabled || !enableTracing)) {
    clack.log.info("Tracing and instrumentation are already enabled.");
    return;
  }

  // Never turn off server tracing that the project already enabled.
  const tracingServer = enableTracing || hasTracingEnabled;

  const configPath = await findSvelteConfig();
  // A project can have no Svelte config file, such as one that passes its
  // config to the `sveltekit()` Vite plugin. That's not a wizard failure.
  if (!configPath) {
    Sentry.setTag("svelte-config", "missing");
    clack.log.warning(
      `Couldn't find ${chalk.cyan(SVELTE_CONFIG_FILE)}, so tracing and instrumentation weren't turned on automatically.
Sentry won't start on the server until ${chalk.cyan("instrumentation.server")} is turned on.`,
    );
    await showMissingConfigSnippet(tracingServer);
    return;
  }
  const configFile = path.basename(configPath);

  try {
    const svelteConfigContent = await promises.readFile(configPath, "utf-8");

    const { error, result } = _enableTracingAndInstrumentationInConfig(
      svelteConfigContent,
      tracingServer,
    );

    if (error) {
      clack.log.warning(
        "Failed to automatically enable SvelteKit tracing and instrumentation.",
      );
      debug(error);
      reportCliError(error);
      await showFallbackConfigSnippet(tracingServer, configFile);
      return;
    }

    if (result) {
      await promises.writeFile(configPath, result);
    }

    clack.log.success(
      `Enabled tracing and instrumentation in ${chalk.cyan(configFile)}`,
    );
  } catch (e) {
    clack.log.error(
      `Failed to enable tracing and instrumentation in ${chalk.cyan(
        configFile,
      )}.`,
    );
    debug(e);
    reportCliError(
      new Error(
        `Failed to enable tracing and instrumentation in ${SVELTE_CONFIG_FILE}`,
      ),
      {
        tags: {
          "error-code": String((e as NodeJS.ErrnoException).code ?? "unknown"),
        },
      },
    );
    await showFallbackConfigSnippet(tracingServer, configFile);
    return;
  }
}

export function _enableTracingAndInstrumentationInConfig(
  config: string,
  enableTracing: boolean,
): {
  result?: string;
  error?: string;
} {
  let svelteConfig: ProxifiedModule<t.Program>;
  try {
    svelteConfig = parseModule(config);
  } catch (e) {
    // The caller shows the error and falls back to copy-paste instructions.
    debug(e);
    return {
      error: "Failed to parse Svelte config",
    };
  }

  let configObject: t.ObjectExpression | undefined = undefined;

  // Cases to handle for finding the config object:
  // 1. default export is named object
  // 2. default export is in-place object
  // 3. default export is an identifier, so look up the variable declaration
  recast.visit(svelteConfig.$ast, {
    visitExportDefaultDeclaration(path) {
      const exportDeclarationNode = path.node;
      if (
        exportDeclarationNode.declaration.type === "AssignmentExpression" &&
        exportDeclarationNode.declaration.right.type === "ObjectExpression"
      ) {
        configObject = exportDeclarationNode.declaration.right;
        return false;
      }

      if (exportDeclarationNode.declaration.type === "ObjectExpression") {
        configObject = exportDeclarationNode.declaration;
        return false;
      }

      if (exportDeclarationNode.declaration.type === "Identifier") {
        const identifierName = exportDeclarationNode.declaration.name;
        recast.visit(svelteConfig.$ast, {
          visitVariableDeclarator(path) {
            if (
              path.node.id.type === "Identifier" &&
              path.node.id.name === identifierName &&
              path.node.init?.type === "ObjectExpression"
            ) {
              configObject = path.node.init;
              return false;
            }

            this.traverse(path);
            return undefined;
          },
        });
      }

      this.traverse(path);
      return undefined;
    },
  });

  if (!_isValidConfigObject(configObject)) {
    return {
      error: "Couldn't find the config object",
    };
  }

  // This type cast is safe. For some reason, TS still assumes that `configObject`
  // is `undefined` so we have to tell it that it's not (see check above)
  const validatedConfigObject =
    configObject as recast.types.namedTypes.ObjectExpression;

  const kitProp = validatedConfigObject.properties.find(
    (prop) =>
      prop.type === "ObjectProperty" &&
      prop.key.type === "Identifier" &&
      prop.key.name === "kit",
  );

  if (kitProp?.type !== "ObjectProperty") {
    return {
      error: "Couldn't find the `kit` property",
    };
  }

  if (kitProp.value.type !== "ObjectExpression") {
    return {
      error: `\`kit\` property has unexpected type: ${kitProp.value.type}`,
    };
  }

  // 1. find or add `kit.experimental` property
  // type-cast because TS can't infer the type in `.find` :(
  const kitExperimentalProp = kitProp.value.properties.find(
    (prop) =>
      prop.type === "ObjectProperty" &&
      prop.key.type === "Identifier" &&
      prop.key.name === "experimental",
  ) as t.ObjectProperty | undefined;

  let experimentalObject: t.ObjectExpression;

  if (kitExperimentalProp) {
    if (kitExperimentalProp.value.type !== "ObjectExpression") {
      return {
        error: `Property \`kit.experimental\` has unexpected type: ${kitExperimentalProp.value.type}`,
      };
    }

    experimentalObject = kitExperimentalProp.value;
  } else {
    experimentalObject = b.objectExpression([]);
    kitProp.value.properties.push(
      b.objectProperty(b.identifier("experimental"), experimentalObject),
    );
  }

  // 2. find or add `kit.experimental.tracing` property
  //    find or add `kit.experimental.instrumentation` property
  const kitExperimentalTraingProp = experimentalObject.properties.find(
    (prop) =>
      prop.type === "ObjectProperty" &&
      prop.key.type === "Identifier" &&
      prop.key.name === "tracing",
  ) as t.ObjectProperty | undefined;

  const kitExperimentalInstrumentationProp = experimentalObject.properties.find(
    (prop) =>
      prop.type === "ObjectProperty" &&
      prop.key.type === "Identifier" &&
      prop.key.name === "instrumentation",
  ) as t.ObjectProperty | undefined;

  let experimentalTracingObject: t.ObjectExpression;
  let experimentalInstrumentationObject: t.ObjectExpression;

  if (kitExperimentalTraingProp) {
    if (kitExperimentalTraingProp.value.type !== "ObjectExpression") {
      return {
        error: `Property \`kit.experimental.tracing\` has unexpected type: ${kitExperimentalTraingProp.value.type}`,
      };
    }

    experimentalTracingObject = kitExperimentalTraingProp.value;
  } else {
    experimentalTracingObject = b.objectExpression([]);
    experimentalObject.properties.push(
      b.objectProperty(b.identifier("tracing"), experimentalTracingObject),
    );
  }

  if (kitExperimentalInstrumentationProp) {
    if (kitExperimentalInstrumentationProp.value.type !== "ObjectExpression") {
      return {
        error: `Property \`kit.experimental.instrumentation\` has unexpected type: ${kitExperimentalInstrumentationProp.value.type}`,
      };
    }

    experimentalInstrumentationObject =
      kitExperimentalInstrumentationProp.value;
  } else {
    experimentalInstrumentationObject = b.objectExpression([]);
    experimentalObject.properties.push(
      b.objectProperty(
        b.identifier("instrumentation"),
        experimentalInstrumentationObject,
      ),
    );
  }

  // 3. find or add `kit.experimental.tracing.server` property
  //    find or add `kit.experimental.instrumentation.server` property
  const kitExperimentalTracingSeverProp =
    experimentalTracingObject.properties.find(
      (prop) =>
        prop.type === "ObjectProperty" &&
        prop.key.type === "Identifier" &&
        prop.key.name === "server",
    ) as t.ObjectProperty | undefined;

  const kitExperimentalInstrumentationSeverProp =
    experimentalInstrumentationObject.properties.find(
      (prop) =>
        prop.type === "ObjectProperty" &&
        prop.key.type === "Identifier" &&
        prop.key.name === "server",
    ) as t.ObjectProperty | undefined;

  if (kitExperimentalTracingSeverProp) {
    if (kitExperimentalTracingSeverProp.value.type !== "BooleanLiteral") {
      return {
        error: `Property \`kit.experimental.tracing.server\` has unexpected type: ${kitExperimentalTracingSeverProp.value.type}`,
      };
    }

    // Never turn off server tracing that the file already enables, even when
    // the loaded config didn't show it.
    kitExperimentalTracingSeverProp.value = b.booleanLiteral(
      enableTracing || kitExperimentalTracingSeverProp.value.value,
    );
  } else {
    experimentalTracingObject.properties.push(
      b.objectProperty(b.identifier("server"), b.booleanLiteral(enableTracing)),
    );
  }

  if (kitExperimentalInstrumentationSeverProp) {
    if (
      kitExperimentalInstrumentationSeverProp.value.type !== "BooleanLiteral"
    ) {
      return {
        error: `Property \`kit.experimental.instrumentation.server\` has unexpected type: ${kitExperimentalInstrumentationSeverProp.value.type}`,
      };
    }
    kitExperimentalInstrumentationSeverProp.value = b.booleanLiteral(true);
  } else {
    experimentalInstrumentationObject.properties.push(
      b.objectProperty(b.identifier("server"), b.booleanLiteral(true)),
    );
  }

  try {
    return {
      result: generateCode(svelteConfig).code,
    };
  } catch (e) {
    debug(e);
    return {
      error: "Failed to generate code for Svelte config",
    };
  }
}

function _isValidConfigObject(
  o: t.ObjectExpression | undefined,
): o is t.ObjectExpression {
  return !!o;
}

async function showFallbackConfigSnippet(
  tracingServer: boolean,
  configFile: string,
): Promise<void> {
  const codeSnippet = makeCodeSnippet(true, (unchanged, plus) =>
    unchanged(`const config = {
preprocess: vitePreprocess(),

kit: {
  adapter: adapter(),
  ${plus(`experimental: {
    instrumentation: {
      server: true,
    },
    tracing: {
      server: ${tracingServer},
    },
  },`)}
},
};
`),
  );

  await showCopyPasteInstructions({
    filename: configFile,
    codeSnippet,
  });
}

/**
 * For a SvelteKit 2 project with no Svelte config file. SvelteKit 2.62+ takes
 * the `kit` options in the `sveltekit()` Vite plugin.
 */
async function showMissingConfigSnippet(tracingServer: boolean): Promise<void> {
  const codeSnippet = makeCodeSnippet(true, (unchanged, plus) =>
    unchanged(`sveltekit({
  kit: {
    ${plus(`experimental: {
      instrumentation: {
        server: true,
      },
      tracing: {
        server: ${tracingServer},
      },
    },`)}
  },
}),
`),
  );

  await showCopyPasteInstructions({
    instructions: `Add these ${chalk.cyan("kit")} options to the ${chalk.cyan(
      "sveltekit()",
    )} plugin in ${chalk.cyan("vite.config")} (SvelteKit 2.62+), or create a ${chalk.cyan(
      SVELTE_CONFIG_FILE,
    )} with them:`,
    codeSnippet,
  });
}

/** SvelteKit 3 turns on server tracing in the `sveltekit()` Vite plugin. */
async function showViteTracingSnippet(): Promise<void> {
  const codeSnippet = makeCodeSnippet(true, (unchanged, plus) =>
    unchanged(`sveltekit({
  ${plus(`tracing: {
    server: true,
  },`)}
}),
`),
  );

  await showCopyPasteInstructions({
    instructions: `To turn on SvelteKit's server tracing, add this to the ${chalk.cyan(
      "sveltekit()",
    )} plugin in ${chalk.cyan("vite.config")}:`,
    codeSnippet,
  });
}
