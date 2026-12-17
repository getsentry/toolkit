/**
 * Source maps setup for Rollup: install the Sentry Rollup plugin and show
 * the config change to make.
 */

import chalk from "chalk";
import {
  abortIfCancelled,
  addDotEnvSentryBuildPluginFile,
} from "../../utils/clack/index.js";
import { clack } from "../../utils/clack/prompts.js";
import { ensureBundlerPlugin } from "../utils/bundler-plugin.js";

import type {
  SourceMapUploadToolConfigurationFunction,
  SourceMapUploadToolConfigurationOptions,
} from "./types.js";

/** The Rollup config change the wizard asks the user to make. */
export const getRollupCodeSnippet = (
  options: SourceMapUploadToolConfigurationOptions,
  importPath: string,
) =>
  chalk.gray(`
${chalk.greenBright(`import { sentryRollupPlugin } from "${importPath}";`)}

export default {
  // Leave \`output.sourcemap\` unset. The Sentry plugin then generates hidden source
  // maps and removes them from the build output after uploading them. If you set it,
  // add \`sourcemaps: { delete: true }\` to the plugin options to remove your maps.
  plugins: [
    // Put the Sentry rollup plugin after all other plugins
    ${chalk.greenBright(`sentryRollupPlugin({
      authToken: process.env.SENTRY_AUTH_TOKEN,
      org: "${options.orgSlug}",
      project: "${options.projectSlug}",${
        options.selfHosted ? `\n      url: "${options.url}",` : ""
      }
    }),`)}
  ],
};
`);

export const configureRollupPlugin: SourceMapUploadToolConfigurationFunction =
  async (options) => {
    const importPath = await ensureBundlerPlugin(
      "rollup",
      options.forceInstall,
    );

    clack.log.step(`Add the following code to your rollup config:`);

    // Printed outside clack's gutter so that it can be copied/pasted directly
    clack.rawOutput(getRollupCodeSnippet(options, importPath));

    await abortIfCancelled(
      clack.atTerminal.select({
        followUp: "Add the code above to your rollup config.",
        message: "Did you copy the snippet above?",
        options: [{ label: "Yes, continue!", value: true }],
        initialValue: true,
      }),
    );

    await addDotEnvSentryBuildPluginFile(options.authToken);
  };
