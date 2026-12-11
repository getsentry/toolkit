import { describe, expect, inject, it } from "vitest";
import { runCli } from "./utils.js";

describe("sentry wizard --help", () => {
  it("prints the up to date help", () => {
    const { exitCode, stdout } = runCli(["wizard", "--help"]);

    expect(exitCode).toBe(0);
    expect(stdout).toMatchInlineSnapshot(`
      "USAGE
        sentry wizard [<org>/<project>] [<integration>]
        sentry wizard --help

      Set up Sentry in the project in the current directory. The wizard asks you a few questions, installs the Sentry SDK for your framework, writes its configuration, and sets up source map or debug file uploads.

      It logs in with your \`sentry auth login\` account (or starts a login) on the Sentry instance the rest of the CLI uses, and lets you pick or create the Sentry project to send data to. Pass \`<org>/<project>\` first to skip those questions, or \`<org>/\` to pick only the project. Pass an integration, such as \`nextjs\`, to skip the integration picker. Integrations: react-native, flutter, ios, apple-snapshots, angular, android, nextjs, nuxt, remix, react-router, sveltekit, cloudflare, sourcemaps. Any case and \`-\`, \`_\` or \`.\` separators work, so \`reactNative\` and \`react_native\` are \`react-native\`, and \`next.js\` is \`nextjs\`.

      An integration id is never read as a project or org, and a single bare word is always read as an integration. To name a project or org, write it with a \`/\`: \`my-org/my-project\`, \`my-org/\`, or \`/my-project\` (for a project spelled like an integration, \`my-org/nextjs\`).

      Every question has an id. A yes/no question's flag is named after it: \`--replay\` answers yes and \`--no-replay\` answers no, in every wizard that asks it. \`--answers <file>\` answers any question, from a JSON object keyed by question id, such as \`{"tracing": true, "package-manager": "pnpm"}\`; \`--answers -\` reads it from standard input. A flag wins over the file, and the wizard still asks the questions nothing answered.

      Set \`SENTRY_SPOTLIGHT=1\` to set up Spotlight for local development instead, without a Sentry account or login. Use the global \`--verbose\` flag for the wizard's debug output.

      The wizard changes files in your project. To have a coding agent set up Sentry instead, run \`sentry init\`, which prints the agent's setup guide and changes nothing.

      Examples:
        sentry wizard # Pick an integration and a project, then set it up
        sentry wizard nextjs # Set up Next.js, picking the project
        sentry wizard my-org/my-project nextjs # Set up Next.js for a known org and project
        sentry wizard my-org/my-project nextjs --answers answers.json # Set up Next.js without a terminal, with the answers in a file
        SENTRY_SPOTLIGHT=1 sentry wizard nextjs # Set up Next.js for Spotlight, without a Sentry account

      FLAGS
        -f [--force]                                                                     Change a project with uncommitted changes without asking, and install the SDK even when the package manager's checks fail                                                                                                                [default = false]
           [--app-target]                                                                Xcode app target that SnapshotPreviews uses, instead of picking one (apple-snapshots only)
           [--hosted-test-target]                                                        Hosted XCTest target that renders the snapshots, instead of picking one (apple-snapshots only)
           [--answers]                                                                   JSON file of answers to the wizard's questions, keyed by question id ("-" reads standard input)
           [--tracing/--no-tracing]                                                      Answer yes to "Do you want to enable Tracing to track the performance of your application?" instead of asking; --no-tracing answers no
           [--replay/--no-replay]                                                        Answer yes to "Do you want to enable Session Replay to get a video-like reproduction of errors during a user session?" instead of asking; --no-replay answers no
           [--logs/--no-logs]                                                            Answer yes to "Do you want to enable Logs to send your application logs to Sentry?" instead of asking; --no-logs answers no
           [--profiling/--no-profiling]                                                  Answer yes to "Do you want to enable Profiling to track application performance in detail?" instead of asking; --no-profiling answers no
           [--feedback/--no-feedback]                                                    Answer yes to "Do you want to enable the User Feedback Widget to collect feedback from your users?" instead of asking; --no-feedback answers no (react-native only)
           [--instrumentation-api/--no-instrumentation-api]                              Answer yes to "Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware?" instead of asking; --no-instrumentation-api answers no (react-router only)
           [--example-page/--no-example-page]                                            Answer yes to "Do you want to create an example page to test your Sentry setup?" instead of asking; --no-example-page answers no
           [--example-component/--no-example-component]                                  Answer yes to "Do you want to create an example component to test your Sentry setup?" instead of asking; --no-example-component answers no (angular, nuxt only)
           [--pod-install/--no-pod-install]                                              Answer yes to "Do you want to run pod install now?" instead of asking; --no-pod-install answers no (react-native only)
           [--update-packages/--no-update-packages]                                      Answer yes to "Do you want to update Sentry packages that are already installed to the latest version?" instead of asking; --no-update-packages answers no
           [--run-formatters/--no-run-formatters]                                        Answer yes to "Do you want to run your project's formatters (Prettier, Biome) on the changed files?" instead of asking; --no-run-formatters answers no
           [--mcp/--no-mcp]                                                              Answer yes to "Do you want to add a project-scoped MCP server configuration for the Sentry MCP?" instead of asking; --no-mcp answers no
           [--add-package-override/--no-add-package-override]                            Answer yes to "Do you want to add an override for … version …?" instead of asking; --no-add-package-override answers no
           [--build-command-confirmed/--no-build-command-confirmed]                      Answer yes to "Is … … your production build command?" instead of asking; --no-build-command-confirmed answers no
           [--ci-configured/--no-ci-configured]                                          Answer yes to "Did you configure CI as shown above?" instead of asking; --no-ci-configured answers no
           [--ci-upload-step-added/--no-ci-upload-step-added]                            Answer yes to "Add a step to your CI pipeline that runs the … script right after building your application." instead of asking; --no-ci-upload-step-added answers no
           [--configure-mcp-now/--no-configure-mcp-now]                                  Answer yes to "Would you like to configure MCP for your IDE now?" instead of asking; --no-configure-mcp-now answers no
           [--continue-unknown-sdk-version/--no-continue-unknown-sdk-version]            Answer yes to "Could not detect Sentry React Native SDK version. Do you want to continue anyway?" instead of asking; --no-continue-unknown-sdk-version answers no
           [--continue-unsupported-nuxt/--no-continue-unsupported-nuxt]                  Answer yes to "Do you want to continue anyway?" instead of asking; --no-continue-unsupported-nuxt answers no
           [--continue-unsupported-sveltekit/--no-continue-unsupported-sveltekit]        Answer yes to "Do you want to continue anyway?" instead of asking; --no-continue-unsupported-sveltekit answers no
           [--continue-unsupported-version/--no-continue-unsupported-version]            Answer yes to "Do you want to continue anyway?" instead of asking; --no-continue-unsupported-version answers no
           [--continue-with-uncommitted-changes/--no-continue-with-uncommitted-changes]  Answer yes to "Do you want to continue anyway?" instead of asking; --no-continue-with-uncommitted-changes answers no
           [--continue-without-git/--no-continue-without-git]                            Answer yes to "You are not inside a git repository. The wizard will create and update files. Do you want to continue anyway?" instead of asking; --no-continue-without-git answers no
           [--continue-without-package/--no-continue-without-package]                    Answer yes to "… does not seem to be installed. Do you still want to continue?" instead of asking; --no-continue-without-package answers no
           [--copy-mcp-config/--no-copy-mcp-config]                                      Answer yes to "Copy configuration to clipboard?" instead of asking; --no-copy-mcp-config answers no
           [--deploy-command-confirmed/--no-deploy-command-confirmed]                    Answer yes to "Is … … your build and deploy command?" instead of asking; --no-deploy-command-confirmed answers no
           [--enable-source-maps/--no-enable-source-maps]                                Answer yes to "Source maps are disabled by … in …. Should the wizard remove this setting so that Sentry can un-minify your stack traces?" instead of asking; --no-enable-source-maps answers no
           [--fastlane/--no-fastlane]                                                    Answer yes to "Found a Fastfile in your project. Do you want to configure a lane to upload debug symbols to Sentry?" instead of asking; --no-fastlane answers no
           [--has-tool-config/--no-has-tool-config]                                      Answer yes to "Do you have a … config file (e.g. …)?" instead of asking; --no-has-tool-config answers no
           [--install-package/--no-install-package]                                      Answer yes to "Do you want to install …?" instead of asking; --no-install-package answers no
           [--install-sentry-cli/--no-install-sentry-cli]                                Answer yes to "You don't have Sentry CLI installed. Do you want to install it?" instead of asking; --no-install-sentry-cli answers no
           [--modify-metro-config/--no-modify-metro-config]                              Answer yes to "Metro Config already contains Sentry-related code. Should the wizard modify it anyway?" instead of asking; --no-modify-metro-config answers no
           [--modify-next-config/--no-modify-next-config]                                Answer yes to "… already contains Sentry SDK configuration. Should the wizard modify it anyways?" instead of asking; --no-modify-next-config answers no
           [--modify-vite-config/--no-modify-vite-config]                                Answer yes to "… already contains Sentry-related code. Should the wizard modify it anyway?" instead of asking; --no-modify-vite-config answers no
           [--modify-webpack-config/--no-modify-webpack-config]                          Answer yes to "Seems like … already contains Sentry-related code. Should the wizard modify it anyway?" instead of asking; --no-modify-webpack-config answers no
           [--next-config-snippet-added/--no-next-config-snippet-added]                  Answer yes to "Are you done putting the snippet above into …?" instead of asking; --no-next-config-snippet-added answers no
           [--nextjs-error-page-added/--no-nextjs-error-page-added]                      Answer yes to "Did you add the code to your … file as described above?" instead of asking; --no-nextjs-error-page-added answers no
           [--nextjs-error-page-modified/--no-nextjs-error-page-modified]                Answer yes to "Did you modify your … file as described above?" instead of asking; --no-nextjs-error-page-modified answers no
           [--nextjs-global-error-added/--no-nextjs-global-error-added]                  Answer yes to "Did you add the code to your … file as described above?" instead of asking; --no-nextjs-global-error-added answers no
           [--nuxt-4/--no-nuxt-4]                                                        Answer yes to "Are you using Nuxt version 4?" instead of asking; --no-nuxt-4 answers no
           [--overwrite-sentry-config/--no-overwrite-sentry-config]                      Answer yes to "Found existing Sentry … config (…). Overwrite …?" instead of asking; --no-overwrite-sentry-config answers no
           [--overwrite-sentry-script/--no-overwrite-sentry-script]                      Answer yes to "Do you want to overwrite it?" instead of asking; --no-overwrite-sentry-script answers no
           [--react-router-reveal/--no-react-router-reveal]                              Answer yes to "Would you like to try running … to generate entry files?" instead of asking; --no-react-router-reveal answers no
           [--reduce-pii/--no-reduce-pii]                                                Answer yes to "Sentry collects request data, user info, and other context by default. Do you want to reduce this to avoid sending personally identifiable information (PII)? More info: …" instead of asking; --no-reduce-pii answers no
           [--sdk-set-up/--no-sdk-set-up]                                                Answer yes to "Did you set up your Sentry SDK?" instead of asking; --no-sdk-set-up answers no
           [--sdk-updated-manually/--no-sdk-updated-manually]                            Answer yes to "Did you update your SDK to the latest version?" instead of asking; --no-sdk-updated-manually answers no
           [--test-event-sent/--no-test-event-sent]                                      Answer yes to "Have you successfully sent a test event?" instead of asking; --no-test-event-sent answers no
           [--tunnel-route/--no-tunnel-route]                                            Answer yes to "Do you want to route Sentry requests in the browser through your Next.js server to avoid ad blockers?" instead of asking; --no-tunnel-route answers no
           [--upload-after-build/--no-upload-after-build]                                Answer yes to "Do you want to automatically run the … script after each production build?" instead of asking; --no-upload-after-build answers no
           [--use-detected-build-folder/--no-use-detected-build-folder]                  Answer yes to "Detected one possible build folder. Use "…" as your build artifacts folder?" instead of asking; --no-use-detected-build-folder answers no
           [--uses-ci/--no-uses-ci]                                                      Answer yes to "Are you using a CI/CD tool to build and deploy your application?" instead of asking; --no-uses-ci answers no
           [--wrangler-setup/--no-wrangler-setup]                                        Answer yes to "Do you want to proceed with the Wrangler setup?" instead of asking; --no-wrangler-setup answers no
        -h  --help                                                                       Print help information and exit
            --                                                                           All subsequent inputs should be interpreted as arguments

      ARGUMENTS
        org/project-or-integration...  <org>/<project> to set up (skips the project picker), then the integration (skips the integration picker)
      "
    `);
  });

  // Flags of `npx @sentry/wizard` that `sentry wizard` dropped. `--org` and
  // `--project` still work: every CLI command takes them as hidden flags that
  // set SENTRY_ORG and SENTRY_PROJECT.
  it.each([
    ["--signup"],
    ["-s"],
    ["--promo-code", "CODE"],
    ["--coming-from", "partner"],
    ["-i", "nextjs"],
    ["--saas"],
    ["--spotlight"],
    ["--force-install"],
    ["--ignore-git-changes"],
    ["--disable-telemetry"],
    ["--debug"],
  ])("rejects the removed flag %s", (...flag) => {
    const { exitCode, stderr } = runCli(["wizard", ...flag]);

    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/^No (flag|alias) registered for /);
  });

  // `--url` is also a sentry-cli v3 flag, so it runs as its v4 equivalent
  // with a warning (`v3-equivalents.ts`) instead of failing to parse. The URL
  // is the mock Sentry API's, so the rerun never reaches another host.
  it("runs --url as SENTRY_URL, with the v3 syntax warning", () => {
    const url = inject("sentryUrl");
    const { stderr } = runCli(["wizard", "--url", url]);

    expect(stderr).toContain(
      `Warning: this is sentry-cli v3 syntax, which a future release will stop accepting. Running: SENTRY_URL=${url} sentry wizard\n` +
        "Note: v4 reads the Sentry URL from SENTRY_URL, not --url.",
    );
  });
});
